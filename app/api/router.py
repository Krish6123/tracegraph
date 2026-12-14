import logging
import uuid
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

import app.db.repository as db_repo
from app.analysis.engine import analyze_repository
from app.analysis.impact import analyze_impact
from app.api.deps import get_db
from app.api.schemas import (
    AnalysisSummaryResponse,
    AnalyzeRequest,
    EntitySchema,
    FileChangeSchema,
    GitImpactRequest,
    GitImpactResponse,
    ImpactReportSchema,
    RelationshipSchema,
)
from app.scanner.repository import RepositoryAccessError, validate_repository_path

logger = logging.getLogger("tracegraph.api")

router = APIRouter()


def _entity_to_schema(e) -> EntitySchema:
    return EntitySchema(
        id=e.id,
        name=e.name,
        entity_type=e.entity_type,
        file_path=e.file_path,
        line_number=e.line_number,
        parent_id=e.parent_id,
    )


def _validate_repo_or_400(raw_path: str) -> str:
    try:
        resolved = validate_repository_path(raw_path)
    except (RepositoryAccessError, ValueError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except FileNotFoundError:
        raise HTTPException(status_code=400, detail="Repository path does not exist")
    except NotADirectoryError:
        raise HTTPException(status_code=400, detail="Path is not a directory")
    return str(resolved)


@router.get("/health")
def health_check():
    return {"status": "ok"}


@router.post("/analyze", response_model=AnalysisSummaryResponse)
def analyze(req: AnalyzeRequest, db: Session = Depends(get_db)):
    from app.git.provider import GitError, GitProvider

    validated_path = _validate_repo_or_400(req.repository_path)

    try:
        is_git_root = GitProvider.is_git_repository_root(validated_path)
        if is_git_root and GitProvider.has_uncommitted_changes(validated_path):
            raise HTTPException(
                status_code=400,
                detail="Repository has uncommitted changes. Commit or stash them before analysis.",
            )
    except GitError as e:
        raise HTTPException(status_code=400, detail=str(e))

    try:
        result = analyze_repository(validated_path)
    except (RepositoryAccessError, ValueError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except FileNotFoundError:
        raise HTTPException(status_code=400, detail="Repository path does not exist")
    except NotADirectoryError:
        raise HTTPException(status_code=400, detail="Path is not a directory")
    except Exception:
        logger.exception("Unexpected error during repository analysis")
        raise HTTPException(status_code=500, detail="Repository analysis failed due to an internal error.")

    commit_hash = None
    if is_git_root:
        try:
            commit_hash = GitProvider.get_current_commit(validated_path)
        except Exception as e:
            logger.warning("Failed to resolve HEAD commit for repository: %s", e)
            commit_hash = None

    analysis_id = str(uuid.uuid4())

    try:
        db_repo.save_analysis(db, analysis_id, result, commit_hash=commit_hash)
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("Failed to persist analysis results for analysis_id=%s", analysis_id)
        raise HTTPException(status_code=500, detail="Failed to store analysis results.")

    return AnalysisSummaryResponse(
        analysis_id=analysis_id,
        repository_path=result.repository_path,
        total_entities=len(result.entities),
        total_relationships=len(result.relationships),
        status="success",
        commit_hash=commit_hash,
    )


@router.post("/analysis/{analysis_id}/git-impact", response_model=GitImpactResponse)
def get_git_impact(analysis_id: str, req: GitImpactRequest, db: Session = Depends(get_db)):
    record = db_repo.get_analysis(db, analysis_id)
    if not record:
        raise HTTPException(status_code=404, detail="Analysis not found")

    from app.analysis.git_impact import analyze_git_impact
    from app.git.provider import GitError, GitProvider

    validated_path = _validate_repo_or_400(record.repository_path)

    try:
        if not GitProvider.is_git_repository_root(validated_path):
            raise HTTPException(
                status_code=400,
                detail="Repository path is not a Git repository root",
            )
    except GitError as e:
        raise HTTPException(status_code=400, detail=str(e))

    raw_base = req.base_ref.strip() if req.base_ref else ""
    is_default_baseline = not raw_base or raw_base == "Saved analysis commit"

    try:
        if is_default_baseline:
            if not record.commit_hash:
                raise HTTPException(
                    status_code=400,
                    detail="Analysis has no saved commit hash. Please specify a valid base Git reference.",
                )
            base_ref = GitProvider.validate_ref(record.commit_hash)
            if not GitProvider.ref_exists(validated_path, base_ref):
                raise HTTPException(
                    status_code=400,
                    detail=f"Saved analysis commit '{base_ref}' does not exist in repository",
                )
        else:
            base_ref = GitProvider.validate_ref(raw_base)
            if not GitProvider.ref_exists(validated_path, base_ref):
                raise HTTPException(
                    status_code=400,
                    detail=f"Git reference '{base_ref}' does not exist in repository",
                )

        target_ref = (
            GitProvider.validate_ref(req.target_ref)
            if req.target_ref and req.target_ref.strip()
            else None
        )
        if target_ref is not None and not GitProvider.ref_exists(validated_path, target_ref):
            raise HTTPException(
                status_code=400,
                detail=f"Git target reference '{target_ref}' does not exist in repository",
            )

        changes = GitProvider.get_changed_files(validated_path, base_ref, target_ref)
    except GitError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except HTTPException:
        raise
    except Exception:
        logger.exception("Unexpected error during git-impact calculation for analysis_id=%s", analysis_id)
        raise HTTPException(status_code=500, detail="Git impact comparison failed due to an internal error.")

    graph = db_repo.reconstruct_graph(db, analysis_id)
    report = analyze_git_impact(graph, changes)

    return GitImpactResponse(
        changes=[
            FileChangeSchema(
                change_type=c.change_type.value,
                path=c.path,
                old_path=c.old_path,
            )
            for c in report.changes
        ],
        mapped_entities=[_entity_to_schema(e) for e in report.mapped_entities],
        potentially_affected_dependents=[
            _entity_to_schema(e) for e in report.potentially_affected_dependents
        ],
    )


@router.get("/analysis/{analysis_id}", response_model=AnalysisSummaryResponse)
def get_analysis_summary(analysis_id: str, db: Session = Depends(get_db)):
    record = db_repo.get_analysis(db, analysis_id)
    if not record:
        raise HTTPException(status_code=404, detail="Analysis not found")

    total_entities = db_repo.count_entities(db, analysis_id)
    total_relationships = db_repo.count_relationships(db, analysis_id)

    return AnalysisSummaryResponse(
        analysis_id=analysis_id,
        repository_path=record.repository_path,
        total_entities=total_entities,
        total_relationships=total_relationships,
        status=record.status,
        parse_errors=record.parse_errors,
        packages=record.packages,
        commit_hash=record.commit_hash,
    )


@router.get("/analysis/{analysis_id}/entities", response_model=list[EntitySchema])
def get_entities(analysis_id: str, db: Session = Depends(get_db)):
    if not db_repo.analysis_exists(db, analysis_id):
        raise HTTPException(status_code=404, detail="Analysis not found")

    entities = db_repo.get_entities(db, analysis_id)
    return [
        EntitySchema(
            id=e.entity_id,
            name=e.name,
            entity_type=e.entity_type,
            file_path=e.file_path,
            line_number=e.line_number,
            parent_id=e.parent_id,
        )
        for e in entities
    ]


@router.get("/analysis/{analysis_id}/relationships", response_model=list[RelationshipSchema])
def get_relationships(analysis_id: str, db: Session = Depends(get_db)):
    if not db_repo.analysis_exists(db, analysis_id):
        raise HTTPException(status_code=404, detail="Analysis not found")

    relationships = db_repo.get_relationships(db, analysis_id)
    return [
        RelationshipSchema(
            source_id=r.source_id,
            target_id=r.target_id,
            relationship_type=r.relationship_type,
        )
        for r in relationships
    ]


@router.get("/analysis/{analysis_id}/impact", response_model=ImpactReportSchema)
def get_impact(
    analysis_id: str,
    entity_id: str = Query(..., description="The ID of the entity to analyze"),
    db: Session = Depends(get_db),
):
    if not db_repo.analysis_exists(db, analysis_id):
        raise HTTPException(status_code=404, detail="Analysis not found")

    graph = db_repo.reconstruct_graph(db, analysis_id)

    if not graph.has_node(entity_id):
        raise HTTPException(status_code=404, detail="Unknown entity_id")

    try:
        report = analyze_impact(graph, entity_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="Unknown entity_id")

    return ImpactReportSchema(
        selected_entity=_entity_to_schema(report.selected_entity),
        direct_dependencies=[_entity_to_schema(e) for e in report.direct_dependencies],
        indirect_dependencies=[_entity_to_schema(e) for e in report.indirect_dependencies],
        direct_dependents=[_entity_to_schema(e) for e in report.direct_dependents],
        indirect_dependents=[_entity_to_schema(e) for e in report.indirect_dependents],
    )

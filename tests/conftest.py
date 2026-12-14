from pathlib import Path

import pytest


@pytest.fixture
def sample_project_dir(tmp_path: Path) -> Path:
    """Create an isolated copy of the 4-file sample Python project."""
    project_dir = tmp_path / "sample_project"
    project_dir.mkdir()

    (project_dir / "database.py").write_text(
        'def save_transaction():\n    print("Transaction saved")\n',
        encoding="utf-8",
    )
    (project_dir / "payment.py").write_text(
        "from database import save_transaction\n\n"
        "def process_payment():\n    save_transaction()\n",
        encoding="utf-8",
    )
    (project_dir / "orders.py").write_text(
        "from payment import process_payment\n\n"
        "def create_order():\n    process_payment()\n",
        encoding="utf-8",
    )
    (project_dir / "main.py").write_text(
        "from orders import create_order\n\n"
        "def main():\n    create_order()\n\n"
        'if __name__ == "__main__":\n    main()\n',
        encoding="utf-8",
    )
    return project_dir


@pytest.fixture
def realistic_project_dir(tmp_path: Path) -> Path:
    """Create an isolated multi-package Python project in a temporary directory."""
    project_dir = tmp_path / "realistic_project"
    (project_dir / "models").mkdir(parents=True)
    (project_dir / "services").mkdir(parents=True)
    (project_dir / "utils").mkdir(parents=True)

    (project_dir / "models" / "__init__.py").write_text("", encoding="utf-8")
    (project_dir / "models" / "order.py").write_text(
        "class Order:\n    def validate(self):\n        pass\n",
        encoding="utf-8",
    )

    (project_dir / "services" / "__init__.py").write_text("", encoding="utf-8")
    (project_dir / "services" / "auth_service.py").write_text(
        "def check():\n    pass\n\n"
        "class Auth:\n    def validate(self):\n        pass\n",
        encoding="utf-8",
    )
    (project_dir / "services" / "payment_service.py").write_text(
        "from models.order import Order\n"
        "from services import auth_service as auth\n\n"
        "class PaymentService:\n"
        "    def process(self):\n"
        "        self.validate()\n"
        "        auth.check()\n\n"
        "    def validate(self):\n"
        "        pass\n\n"
        "def process_payment():\n"
        "    pass\n",
        encoding="utf-8",
    )

    (project_dir / "utils" / "__init__.py").write_text("", encoding="utf-8")
    (project_dir / "utils" / "database.py").write_text(
        "def connect():\n    pass\n",
        encoding="utf-8",
    )

    (project_dir / "main.py").write_text(
        "from services.payment_service import PaymentService as PS\n"
        "from services.payment_service import process_payment as charge\n"
        "import services.payment_service as payment_module\n"
        "from utils import database\n"
        "from services import payment_service\n\n"
        "def start():\n"
        "    database.connect()\n\n"
        "    service = PS()\n"
        "    service.process()\n"
        "    PS.process(service)\n"
        "    payment_module.process_payment()\n"
        "    payment_service.process_payment()\n"
        "    charge()\n\n"
        "    obj = get_random()\n"
        "    obj.validate()\n\n"
        "def get_random():\n"
        "    pass\n\n"
        "class Ambiguous:\n"
        "    def validate(self):\n"
        "        pass\n",
        encoding="utf-8",
    )
    return project_dir

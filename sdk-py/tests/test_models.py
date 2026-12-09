# The models in src/metaphor_sdk/_models.py are generated from the API's contract. This fails when
# the contract changed and they were not made again: run `uv run datamodel-codegen`.

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_the_models_match_the_contract(tmp_path: Path) -> None:
    made = tmp_path / "_models.py"
    subprocess.run(
        [sys.executable, "-m", "datamodel_code_generator", "--output", str(made)],
        cwd=ROOT,
        check=True,
        capture_output=True,
    )
    kept = (ROOT / "src" / "metaphor_sdk" / "_models.py").read_text()
    assert made.read_text() == kept, "The models are out of date: run `uv run datamodel-codegen`."

"""Run the synthetic browser editor and signing journey against a disposable owner."""
import argparse
import json
import os
from pathlib import Path
import tempfile

from rehearse_register_delivery import cluster, run


def verify(workspace, web):
    fixture = Path(__file__).resolve().parents[1] / "tests/fixtures/register-delivery"
    service = workspace.resolve() / "services/water"
    with tempfile.TemporaryDirectory(prefix="forms-", dir="/tmp") as directory:
        root = Path(directory).resolve()
        replacements = {}
        for name in ("journey", "forms"):
            source = root / f"{name}_test.go"
            source.write_text((fixture / f"{name}.go.tmpl").read_text().replace("kimepop.local/SERVICE/", "kimepop.local/water/"))
            replacements[str(service / source.name)] = str(source)
        overlay = root / "overlay.json"
        overlay.write_text(json.dumps({"Replace": replacements}))
        run("go", "test", "-c", "-overlay", overlay, "-o", root / "check", ".",
            cwd=service, env=dict(os.environ, GOWORK="off"))
        with cluster(root, ["water"]):
            env = {key: os.environ.get(key, "") for key in
                   ("HOME", "PATH", "NODE_PATH", "KP_TEST_SHOTS", "KP_BROWSER")}
            env.update(KP_TEST_SOCKET=str(root), KP_TEST_WEB=str(web.resolve()), KP_TEST_HELPER=str(fixture / "forms.cjs"))
            run(root / "check", "-test.run", "^TestBusinessForms$", "-test.v", env=env, cwd=service)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=Path)
    parser.add_argument("web", type=Path)
    opts = parser.parse_args()
    verify(opts.workspace, opts.web)

"""Run a synthetic Water-to-Consumer transfer in a trusted EWURA workspace.

Requires absolute KIMEPOP_POSTGRES_BIN, psql, nats-server, Go and Node with Ajv 8.
No ambient database or broker addresses are used. No workspace files change.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
import re
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import tempfile
import time


def run(*args, **options):
    subprocess.run(args, check=True, timeout=300, **options)


@contextmanager
def cluster(root, names=("water", "consumer")):
    pg = Path(os.environ["KIMEPOP_POSTGRES_BIN"])
    if not pg.is_absolute():
        raise ValueError("KIMEPOP_POSTGRES_BIN must be absolute")
    data = root / "pg"
    env = {"PATH": f"{pg}:/usr/bin:/bin", "LC_ALL": "C", "PGCTLTIMEOUT": "240"}
    run(pg / "initdb", "-A", "trust", "-U", "fixture", "-D", data, "--no-locale",
        "-E", "UTF8", "--no-sync", env=env, stdout=subprocess.DEVNULL)
    control = [pg / "pg_ctl", "-D", data, "-w"]
    run(*control, "-l", root / "postgres.log", "-o", f"-h '' -k {root} -p 55437",
        "start", env=env, stdout=subprocess.DEVNULL)
    try:
        for name in names:
            if not re.fullmatch(r"[a-z][a-z0-9_-]*", name):
                raise ValueError("invalid database name")
            run(shutil.which("psql"), "-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", root,
                "-p", "55437", "-U", "fixture", "-d", "postgres", env=env, text=True,
                input=f'CREATE ROLE "{name}" LOGIN; CREATE DATABASE "{name}" OWNER "{name}";'
                      f'REVOKE CONNECT ON DATABASE "{name}" FROM PUBLIC;')
        yield
    finally:
        run(*control, "-m", "fast", "stop", env=env, stdout=subprocess.DEVNULL)


@contextmanager
def broker(root, port):
    proc = subprocess.Popen(["nats-server", "-c", str(root / "broker.conf")],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(200):
            if proc.poll() is not None:
                raise RuntimeError("local JetStream server exited")
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                    break
            except OSError:
                time.sleep(.05)
        else:
            raise TimeoutError("local JetStream startup")
        yield
    finally:
        if proc.poll() is None:
            proc.terminate()
        proc.wait(timeout=60)


def build(root, workspace):
    template = Path(__file__).resolve().parents[1] / "tests/fixtures/register-delivery/journey.go.tmpl"
    for name in ("water", "consumer"):
        service = workspace / "services" / name
        source = root / f"{name}_test.go"
        source.write_text(template.read_text().replace("kimepop.local/SERVICE/", f"kimepop.local/{name}/"))
        overlay = root / f"{name}.json"
        overlay.write_text(json.dumps({"Replace": {str(service / "live_register_test.go"): str(source)}}))
        run("go", "test", "-c", "-overlay", overlay, "-o", root / name, ".",
            env=dict(os.environ, GOWORK="off"), cwd=service)


def rehearse(workspace, contracts, work, web=None):
    with tempfile.TemporaryDirectory(prefix="handoff-", dir=work) as directory:
        root = Path(directory).resolve()
        build(root, workspace)
        client = {}
        if web:
            helper = Path(__file__).resolve().parents[1] / "tests/fixtures/register-delivery/browser.cjs"
            client = {"KP_TEST_WEB": str(web.resolve()), "KP_TEST_HELPER": str(helper),
                      "HOME": os.environ["HOME"], "NODE_PATH": os.environ.get("NODE_PATH", ""),
                      "KP_BROWSER": os.environ.get("KP_BROWSER", ""),
                      "KP_TEST_SHOTS": os.environ.get("KP_TEST_SHOTS", "")}
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        passwords = {name: secrets.token_hex(24) for name in ("water", "consumer")}
        users = []
        for name, subject in [("water", "ew.consumer.referral.water.v1"),
                              ("consumer", "ew.water.receipt.consumer.v1")]:
            publish = [subject, "$JS.API.CONSUMER.>", "$JS.ACK.>", "$JS.API.STREAM.INFO.HANDOFF"]
            if name == "water":
                publish.append("$JS.API.STREAM.CREATE.HANDOFF")
            users.append({"user": name, "password": passwords[name],
                          "permissions": {"publish": publish, "subscribe": ["_INBOX.>"]}})
        config = root / "broker.conf"
        config.write_text(json.dumps({"listen": f"127.0.0.1:{port}", "jetstream": {"store_dir": str(root / "js")},
                                      "authorization": {"users": users}}))
        config.chmod(0o600)
        with cluster(root):
            for name, phase in (("water", "issue"), ("consumer", "receive"), ("water", "reply")):
                with broker(root, port):
                    run(root / name, "-test.run", "^TestLiveJourney$", "-test.v", cwd=workspace / "services" / name,
                        env={**client, "PATH": os.environ["PATH"], "KP_TEST_SOCKET": str(root), "KP_TEST_PHASE": phase,
                             "KP_TEST_BROKER": f"nats://127.0.0.1:{port}", "KP_TEST_PASS": passwords[name],
                             "KP_TEST_WIRE": str(root / "wire.json")})
                if phase != "reply":
                    kind = "referral" if phase == "issue" else "receipt"
                    checker = Path(__file__).resolve().parents[1] / "tests/fixtures/register-delivery/check-wire.cjs"
                    run("node", checker, contracts / f"{kind}.schema.json", root / "wire.json")
                    print(kind, "schema passed", flush=True)
                print(name, phase, "passed", flush=True)


def mesh(workspace):
    grants = {p.parents[1].name: json.loads(p.read_text())
              for p in workspace.glob("services/*/deploy/broker-grants.json")}
    if not grants:
        raise ValueError("expected broker owners")
    with tempfile.TemporaryDirectory(prefix="mesh-", dir="/tmp") as directory:
        root = Path(directory).resolve()
        template = Path(__file__).resolve().parents[1] / "tests/fixtures/register-delivery/mesh.go.tmpl"

        def compile_test(name):
            folder = workspace / "services" / name
            source = root / f"{name}_test.go"
            source.write_text(template.read_text().replace("kimepop.local/SERVICE/", f"kimepop.local/{name}/"))
            overlay = root / f"{name}.json"
            overlay.write_text(json.dumps({"Replace": {str(folder / "internal/adapters/commands/mesh_test.go"): str(source)}}))
            run("go", "test", "-c", "-ldflags=-s -w", "-overlay", overlay, "-o", root / name,
                "./internal/adapters/commands", env=dict(os.environ, GOWORK="off"), cwd=folder)

        with ThreadPoolExecutor(max_workers=2) as pool:
            for name, _ in zip(grants, pool.map(compile_test, grants), strict=True):
                print("built", name, flush=True)
        subjects = sorted({r["Subject"] for rows in grants.values() for r in rows})
        passwords = {name: secrets.token_hex(24) for name in [*grants, "setup"]}
        users = [{"user": "setup", "password": passwords["setup"]}]
        for name, rows in grants.items():
            publish = sorted(r["Subject"] for r in rows if r["Publisher"] == name)
            receive = sorted(r["Subject"] for r in rows if r["Subscriber"] == name)
            package = workspace / "deploy/broker"
            if package.is_dir():
                plan = json.loads((package / f"{name.lower()}.json").read_text())
                if plan != {"owner": name, "publish": publish, "consume": receive}:
                    raise ValueError("deployment does not match the owner grants")
                publish, receive = plan["publish"], plan["consume"]
            for subject in receive:
                key = f"pilot/{name}/{subject}".encode()
                durable = "kp_" + hashlib.sha256(key).hexdigest()[:32]
                publish.extend([f"$JS.API.CONSUMER.INFO.HANDOFF.{durable}",
                                f"$JS.API.CONSUMER.MSG.NEXT.HANDOFF.{durable}",
                                f"$JS.ACK.HANDOFF.{durable}.>"])
            users.append({"user": name, "password": passwords[name],
                          "permissions": {"publish": publish, "subscribe": [f"_INBOX.{name}.>"]}})
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        config = root / "broker.conf"
        config.write_text(json.dumps({"listen": f"127.0.0.1:{port}", "jetstream": {"store_dir": str(root / "js")},
                                      "authorization": {"users": users}}))
        config.chmod(0o600)

        def exercise(name):
            run(root / name, "-test.run", "^TestRegisterMesh$", "-test.v",
                cwd=workspace / "services" / name,
                env={"PATH": os.environ["PATH"], "GOMAXPROCS": "2", "KP_TEST_SOCKET": str(root),
                     "KP_TEST_BROKER": f"nats://127.0.0.1:{port}", "KP_TEST_PASS": passwords[name],
                     "KP_TEST_SETUP": passwords["setup"], "KP_TEST_SUBJECTS": " ".join(subjects)})

        with cluster(root, grants), broker(root, port), ThreadPoolExecutor(max_workers=len(grants)) as pool:
            list(pool.map(exercise, grants))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=Path)
    parser.add_argument("contracts", type=Path)
    parser.add_argument("--all", action="store_true", help="also exercise every registered transfer")
    parser.add_argument("--web", type=Path, help="disposable generated web build with dependencies installed")
    opts = parser.parse_args()
    rehearse(opts.workspace.resolve(), opts.contracts.resolve(), "/tmp", opts.web)
    if opts.all:
        mesh(opts.workspace.resolve())

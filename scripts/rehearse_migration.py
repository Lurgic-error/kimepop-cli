"""Exercise migration and restoration using only newly generated synthetic services."""

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import time
import urllib.error
import urllib.request


def run(*args, cwd, env):
    subprocess.run(args, cwd=cwd, env=env, check=True, timeout=120, stdout=subprocess.DEVNULL)


@contextmanager
def postgres(directory, data, initialize):
    """Use a private Unix socket and a private cluster owned by this drill."""
    binaries = Path(os.environ["KIMEPOP_POSTGRES_BIN"])
    if not binaries.is_absolute():
        raise ValueError("KIMEPOP_POSTGRES_BIN must be absolute")
    env = {"LC_ALL": "C", "PATH": str(binaries) + ":/usr/bin:/bin"}
    if initialize:
        run(binaries / "initdb", "-U", "review", "-D", data, "-A", "trust",
            "--no-locale", "-E", "UTF8", cwd=directory, env=env)
    control = [binaries / "pg_ctl", "-D", data, "-w"]
    run(*control, "-l", directory / "postgres.log", "-o",
        f"-h '' -k {directory} -p 55437", "start", cwd=directory, env=env)
    try:
        yield f"host={directory} port=55437 user=review dbname=postgres sslmode=disable"
    finally:
        run(*control, "-m", "fast", "stop", cwd=directory, env=env)


@contextmanager
def service(project, env):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    config = dict(env, APP_ENV="development", AUTH_MODE="dev", PORT=str(port))
    process = subprocess.Popen([project / "api"], cwd=project, env=config,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def call(path, body=None):
        request = urllib.request.Request(
            f"http://127.0.0.1:{port}" + path,
            data=json.dumps(body).encode() if body else None,
            headers={"Content-Type": "application/json"},
        )
        with opener.open(request, timeout=5) as response:
            return json.load(response)

    try:
        for _ in range(200):
            if process.poll() is not None:
                raise RuntimeError("synthetic service could not start")
            try:
                call("/ready")
                break
            except urllib.error.URLError:
                time.sleep(0.05)
        else:
            raise TimeoutError("synthetic service readiness timeout")
        yield call
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def drill(root, driver):
    binary = root / "kimepop-go"
    project = root / ("sample" + driver)
    env = {name: os.environ[name] for name in ("HOME", "PATH", "GOMAXPROCS", "GOCACHE", "GOPATH")
           if name in os.environ}
    env["DB_DRIVER"] = driver
    run(binary, "new", project.name, "--db", driver, cwd=root, env=env)

    def cli(*args):
        run(binary, *args, cwd=project, env=env)

    def build():
        cli("g")
        cli("doctor")
        run("go", "build", "-trimpath", "-o", "api", ".", cwd=project, env=env)

    def populate(dsn):
        env["DATABASE_URL"] = dsn
        cli("m", "sale", "-f", "name:string!,amount:decimal(20,2)!")
        cli("migrate", "create", "initial")
        cli("migrate", "apply")
        build()
        with service(project, env) as request:
            record = request("/api/v1/sales", {"name": "example", "amount": "9007199254740993.01"})["data"]
        path = project / "internal/modules/sale/sale.spec.json"
        spec = json.loads(path.read_text())
        spec.update(storage="hybrid", columns=["amount"])
        path.write_text(json.dumps(spec, indent=2))
        cli("migrate", "create", "typed-amount")
        cli("migrate", "plan")
        cli("migrate", "apply")
        cli("migrate", "verify")
        build()
        return record

    def verify(dsn, record):
        env["DATABASE_URL"] = dsn
        cli("migrate", "verify")
        with service(project, env) as request:
            saved = request("/api/v1/sales/" + record["saleId"])["data"]
            if saved != record:
                raise RuntimeError("business record changed during migration or restore")

    if driver == "sqlite":
        live, copy = root / "live.db", root / "restore.db"
        record = populate(str(live))
        source, destination = sqlite3.connect(live), sqlite3.connect(copy)
        try:
            source.backup(destination)
            if destination.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                raise RuntimeError("SQLite snapshot failed verification")
        finally:
            destination.close()
            source.close()
        verify(str(copy), record)
    else:
        live, copy = root / "cluster", root / "restored"
        with postgres(root, live, True) as dsn:
            record = populate(dsn)
        if (live / "postmaster.pid").exists():
            raise RuntimeError("PostgreSQL is still running")
        shutil.copytree(live, copy, symlinks=True)
        with postgres(root, copy, False) as dsn:
            verify(dsn, record)
    latest = project / "migrations/000002-typed-amount.json"
    print(driver, "restored and verified", hashlib.sha256(latest.read_bytes()).hexdigest())


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="kp-mig-", dir="/tmp") as work:
        root = Path(work)
        run("go", "build", "-trimpath", "-o", root / "kimepop-go", "./cmd/kimepop-go",
            cwd=Path(__file__).resolve().parents[1], env=os.environ)
        for engine in ("sqlite", "postgres"):
            drill(root, engine)

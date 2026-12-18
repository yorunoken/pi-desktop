"""Private project copy and local review for Pi Desktop on Linux."""
import difflib
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys

LIMIT = 8 * 1024 * 1024
SKIP = {".git", ".hg", ".svn", ".ssh", ".gnupg", ".aws", ".config", ".kube", ".docker",
        ".pi", ".agents", ".codex", ".npmrc", ".netrc", ".git-credentials", ".venv", "node_modules",
        "__pycache__", ".cache", ".next", "target", "dist", "build", "out", "coverage", ".turbo"}


def excluded(name):
    return (name in SKIP or name.startswith((".env", "id_rsa", "id_ed25519")) or
            name.endswith((".pem", ".key", ".p12", ".pfx", ".kdbx")) or
            name in {"credentials.json", "auth.json", "secrets.json"})


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_root(root):
    home = Path.home()
    if root in (home, *home.parents) or len(root.parts) < 3 or root.parts[1] in {
            "etc", "sys", "proc", "dev", "usr", "boot", "run", "var", "root"}:
        raise ValueError("Choose a project folder, not a home or system directory.")
    if root.is_relative_to(home):
        relative = root.relative_to(home)
        if relative.parts[0].startswith(".") and not root.is_relative_to(home / ".local/share/pi-desktop/chats"):
            raise ValueError("This private home directory is outside the project sandbox.")
    if any(excluded(p) and p not in {"build", "out", "dist", "target"} for p in root.parts):
        raise ValueError("Select the project root instead of a protected directory.")


def scan(folder, *, source=False):
    if source:
        # Use the project's ignore rules only on the original. A new ignore file must never hide a deletion.
        result = subprocess.run(["/usr/bin/rg", "--files", "--null", "--hidden", "--no-config",
                                 "--no-ignore-parent", "--no-ignore-global", "--no-ignore-exclude",
                                 "--no-require-git", *[f"--glob=!{name}" for name in SKIP]],
                                cwd=folder, stdout=subprocess.PIPE)
        if result.returncode not in (0, 1):
            raise ValueError("Could not list the project safely.")
        included = set(os.fsdecode(result.stdout).split("\0"))

    def fail(error):
        raise error

    for base, dirs, files in os.walk(folder, onerror=fail):
        dirs[:] = [n for n in dirs if not excluded(n) and not (Path(base) / n).is_symlink()]
        for name in files:
            if excluded(name):
                continue
            path = Path(base) / name
            if source and str(path.relative_to(folder)) not in included:
                continue
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or (source and info.st_size > LIMIT):
                continue
            if info.st_size > LIMIT:
                raise ValueError(f"{path.relative_to(folder)} exceeds the 8 MiB review limit.")
            yield str(path.relative_to(folder)), path.read_bytes(), stat.S_IMODE(info.st_mode) & 0o777


def snapshot(root, state):
    check_root(root)
    if state.is_relative_to(root):
        raise ValueError("Choose a narrower project folder.")
    work = state / "work"
    work.mkdir()
    manifest = {}
    total = 0
    for name, data, mode in scan(root, source=True):
        total += len(data)
        if total > 512 * 1024**2 or len(manifest) >= 30000:
            raise ValueError("Project too large to copy safely. Open a smaller folder.")
        path = work / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        path.chmod(mode | 0o600)
        manifest[name] = digest(data)
    (state / "base").write_text(json.dumps(manifest))


def run(root, state, args):
    # The project mount is disposable. Only the host reviewer can publish changes.
    flags = ["--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session",
             "--cap-drop", "ALL", "--clearenv", "--setenv", "PATH", "/usr/bin",
             "--setenv", "HOME", "/tmp/home", "--setenv", "LANG", "C.UTF-8",
             "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
             "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib", "/lib64",
             "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--dir", "/tmp/home",
             "--bind", str(state / "work"), str(root), "--chdir", str(root)]
    deps = root / "node_modules"
    if deps.is_dir() and not deps.is_symlink():
        flags.extend(["--ro-bind", str(deps), str(deps)])
    os.execv("/usr/bin/bwrap", ["bwrap", *flags, "--", *args])


def parent_fd(root, name, create=False):
    # Walk one component at a time. A directory replaced by a symlink cannot redirect an approval.
    flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
    path = Path(name)
    if path.is_absolute() or ".." in path.parts or not path.name:
        raise ValueError("Invalid project path")
    fd = os.open("/", flags)
    try:
        for part in (*root.parts[1:], *path.parts[:-1]):
            try:
                child = os.open(part, flags, dir_fd=fd)
            except FileNotFoundError:
                if not create:
                    raise
                os.mkdir(part, 0o755, dir_fd=fd)
                child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        return fd
    except BaseException:
        os.close(fd)
        raise


def original(fd, leaf):
    try:
        info = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
    except FileNotFoundError:
        return None, None
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > LIMIT:
        raise ValueError(f"Refusing to replace a link, special or large file: {leaf!r}")
    with os.fdopen(os.open(leaf, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd), "rb") as f:
        return f.read(LIMIT + 1), info.st_mode & 0o777


def current(root, name):
    try:
        fd = parent_fd(root, name)
    except FileNotFoundError:
        return None
    try:
        return original(fd, Path(name).name)[0]
    finally:
        os.close(fd)


def changes(root, state):
    manifest = json.loads((state / "base").read_text())
    work = state / "work"
    updated = {}
    size = 0
    for name, data, _ in scan(work):
        if manifest.pop(name, None) == digest(data):
            continue
        size += len(data)
        if size > 32 * 1024**2 or len(updated) >= 1000:
            raise ValueError("Too many changes. No files applied.")
        updated[name] = data
    updated.update(dict.fromkeys(manifest))
    if len(updated) > 1000:
        raise ValueError("More than 1,000 changes. No files applied.")
    before = json.loads((state / "base").read_text())
    batch = {}
    for name, data in sorted(updated.items()):
        old = current(root, name)
        if (None if old is None else digest(old)) != before.get(name):
            raise ValueError(f"Host file changed. Nothing applied: {name!r}")
        size += len(old or b"")
        if size > 32 * 1024**2:
            raise ValueError("Change set exceeds 32 MiB. Nothing applied.")
        batch[name] = old, data
    return batch


def review(root, batch):
    lines = [f"Project  {ascii(str(root))}", f"{len(batch)} files, {sum(max(len(old or b''), len(new or b'')) for old, new in batch.values()):,} bytes affected", ""]
    for name, (old, new) in batch.items():
        kind = "DELETE" if new is None else "ADD" if old is None else "EDIT"
        lines.append(f"{kind}  {ascii(name)}   {len(old or b''):,} → {len(new or b''):,} bytes")
    for name, (old, new) in batch.items():
        lines.append("\n" + ascii(name))
        if max(len(old or b""), len(new or b"")) > 65536 or b"\0" in (old or b"") + (new or b""):
            lines.append("[Binary or large file. Preview omitted.]")
            continue
        a, b = [(x or b"").decode(errors="replace").splitlines() for x in (old, new)]
        lines.extend(line.encode("unicode_escape").decode("ascii") for line in difflib.unified_diff(a, b, lineterm=""))
    result = subprocess.run(["/usr/bin/zenity", "--text-info", "--title=Pi Desktop · Review project changes",
                             "--width=850", "--height=620", "--font=Monospace 10",
                             "--checkbox=I reviewed the file list and want to apply these changes",
                             "--ok-label=Apply changes", "--cancel-label=Discard changes"],
                            input="\n".join(lines).encode(), timeout=600)
    return result.returncode == 0


def apply(root, batch):
    for name, (old, new) in batch.items():
        fd = parent_fd(root, name, create=old is None)
        leaf = Path(name).name
        try:
            data, mode = original(fd, leaf)
            if data != old:
                raise ValueError(f"Concurrent change. Stopped before {name!r}.")
            if new is None:
                os.unlink(leaf, dir_fd=fd)
            else:
                temp = ".pi-save-" + os.urandom(12).hex()
                with os.fdopen(os.open(temp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=fd), "wb") as f:
                    f.write(new)
                    os.fchmod(f.fileno(), mode if mode is not None else 0o644)
                try:
                    if old is None:
                        os.link(temp, leaf, src_dir_fd=fd, dst_dir_fd=fd)
                    else:
                        os.replace(temp, leaf, src_dir_fd=fd, dst_dir_fd=fd)
                finally:
                    if old is None:
                        os.unlink(temp, dir_fd=fd)
        finally:
            os.close(fd)


if __name__ == "__main__":
    action, state_path, *args = sys.argv[1:]
    root, state = Path.cwd(), Path(state_path)
    if action == "snapshot":
        snapshot(root, state)
    elif action == "run":
        run(root, state, args)
    elif action == "finish":
        batch = changes(root, state)
        if batch:
            if review(root, batch):
                apply(root, batch)
                print(f"Applied {len(batch)} project changes.")
            else:
                print("Discarded sandbox changes. Original files unchanged.")

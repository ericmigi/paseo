"""Checks for bin/code-review. Run: python3 -I local/code-review/bin/test_code_review.py"""
import importlib.machinery
import importlib.util
import os
import subprocess
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))


def load(env=None):
    old = dict(os.environ)
    os.environ.update(env or {})
    try:
        loader = importlib.machinery.SourceFileLoader("code_review", os.path.join(HERE, "code-review"))
        spec = importlib.util.spec_from_loader("code_review", loader)
        mod = importlib.util.module_from_spec(spec)
        loader.exec_module(mod)
        return mod
    finally:
        os.environ.clear()
        os.environ.update(old)


def repo():
    d = tempfile.mkdtemp(prefix="cr-test-")
    git = lambda *a: subprocess.run(["git", "-C", d, *a], check=True, capture_output=True)
    git("init", "-q")
    open(os.path.join(d, "a.py"), "w").write("x = 1\n")
    git("add", ".")
    git("-c", "user.email=t@t", "-c", "user.name=t", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "init")
    open(os.path.join(d, "a.py"), "w").write("x = 2\n")
    open(os.path.join(d, "new.py"), "w").write("y = 1\n")
    os.symlink("/tmp", os.path.join(d, "linkdir"))  # untracked symlink to a directory
    return d


def worktrees(d):
    return subprocess.run(["git", "-C", d, "worktree", "list"], capture_output=True, text=True).stdout.count("\n")


def test_bad_ref_falls_back_without_crash_or_leftover_worktree():
    cr, d = load(), repo()
    cr.neon_out_of_credits = lambda: None
    cr.shutil.which = lambda _: "/usr/bin/agy"  # don't depend on agy being installed
    skip = os.environ.pop("CODE_REVIEW_SKIP_NEON", None)
    rec = {}
    try:
        assert cr.run_neon(d, ("--base", "no-such-ref"), "", rec) is None
    finally:
        if skip is not None:
            os.environ["CODE_REVIEW_SKIP_NEON"] = skip
    assert rec["fallback_reason"].startswith("could not make review copy"), rec
    assert worktrees(d) == 1, "half-made worktree was left behind"


def test_hook_git_vars_do_not_touch_real_index():
    d = repo()
    index = os.path.join(d, ".git", "index")
    before = open(index, "rb").read()
    hook_vars = {"GIT_INDEX_FILE": index, "GIT_DIR": os.path.join(d, ".git")}
    old = dict(os.environ)
    os.environ.update(hook_vars)  # set for the whole run, as inside a git hook
    try:
        cr = load()
        root, copy, diff = cr.make_copy(d, ("--uncommitted", None))
        try:
            assert "x = 2" in diff and "new.py" in diff and "linkdir" in diff, diff
            assert open(index, "rb").read() == before, "real index changed"
        finally:
            cr.remove_copy(root, copy)
    finally:
        os.environ.clear()
        os.environ.update(old)
    assert worktrees(d) == 1


if __name__ == "__main__":
    test_bad_ref_falls_back_without_crash_or_leftover_worktree()
    test_hook_git_vars_do_not_touch_real_index()
    print("ok")

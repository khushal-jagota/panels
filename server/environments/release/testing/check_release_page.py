"""Stop a release that brings no page and does not say why. See docs/what-has-changed.md."""
import json
import subprocess
import sys
from pathlib import Path

FOLDER = "what-has-changed/"
HELP = " See docs/what-has-changed.md."


def check(now, before):
    """Each argument maps a file name of the folder to its bytes."""
    if "card.json" not in now:
        raise ValueError("This release has no what-has-changed/card.json." + HELP)
    card = json.loads(now["card.json"])
    said = [key for key in ("line", "no_page") if isinstance(card.get(key), str) and card[key].strip()]
    if not isinstance(card.get("release"), str) or not card["release"].strip() or len(said) != 1:
        raise ValueError("card.json needs the name of the release, and either a line or the reason for no page." + HELP)
    if "card.json" in before and json.loads(before["card.json"])["release"] == card["release"]:
        raise ValueError("what-has-changed/ still belongs to the release before this one." + HELP)
    if said == ["no_page"]:
        return "No page: " + card["no_page"]
    for name in ("index.html", "picture.webp"):
        if not now.get(name):
            raise ValueError(f"This release has no what-has-changed/{name}." + HELP)
    if now["index.html"] == before.get("index.html"):
        raise ValueError("what-has-changed/index.html is still the page of the release before this one." + HELP)
    return "Page: " + card["line"]


def at(base):
    names = subprocess.check_output(["git", "ls-tree", "--name-only", base, FOLDER], text=True).split("\n")
    return {name.removeprefix(FOLDER): subprocess.check_output(["git", "show", f"{base}:{name}"]) for name in names if name}


if __name__ == "__main__":
    folder = Path(FOLDER)
    now = {path.name: path.read_bytes() for path in folder.iterdir() if path.is_file()} if folder.is_dir() else {}
    try:
        print(check(now, at(sys.argv[1])))
    except ValueError as problem:
        sys.exit(str(problem))

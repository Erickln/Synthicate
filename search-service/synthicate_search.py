"""Entry point of the packaged search service (the Windows app, built by scripts/build-exe.sh).

    synthicate-search serve --port 8002     run the service on 127.0.0.1
    synthicate-search connect <file>        save a YouTube Music login (asks for the headers)

The Docker image and development use `uvicorn app.main:app` instead.
"""

import argparse
import json
import os
import sys

INSTRUCTIONS = """
Copy a YouTube Music login that lasts (about 3 minutes):
  Chrome replaces the login cookies of a normal window within minutes, which breaks a copied
  login. A private window that you close right after copying keeps it working much longer.

  1. Open a new Incognito window: in Chrome press Ctrl+Shift+N.
  2. In that window go to https://music.youtube.com and sign in to YOUR account.
  3. Press F12 -> Network tab. Type  browse  in the filter box.
  4. Click Library in YouTube Music so a request named "browse" appears in the list.
  5. Click that request -> Headers -> scroll to Request Headers. Select everything in that
     section (from the first line down to the last one) and copy it (Ctrl+C).
  6. Paste it below (here in this window only, never in a chat), then press
     Enter, Ctrl+Z, Enter.
  7. Close the Incognito window with the X. Do NOT click "Sign out" (that ends the login).
"""


def serve(port: int) -> None:
    import uvicorn

    from app.main import app

    uvicorn.run(app, host="127.0.0.1", port=port, log_level=os.environ.get("LOG_LEVEL", "info").lower(), access_log=False)


def connect(path: str) -> int:
    from ytmusicapi import YTMusic, setup

    from app.main import clean_auth_headers

    print(INSTRUCTIONS)
    try:
        raw = setup()  # reads the pasted headers until end of input
        headers = clean_auth_headers(json.loads(raw))
    except Exception as exc:  # wrong or empty paste
        print(f"\nThat didn't look like request headers ({exc}). Nothing was saved; try again.")
        return 1
    print("\nchecking the login…")
    try:
        liked = YTMusic(auth=headers).get_liked_songs(limit=5).get("tracks") or []
    except Exception as exc:
        print(f"YouTube Music didn't accept it ({type(exc).__name__}). Nothing was saved; try again.")
        return 1
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(headers, f, indent=2, sort_keys=True)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    print(f"signed in: {len(liked)}+ liked songs visible")
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="synthicate-search")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p_serve = sub.add_parser("serve")
    p_serve.add_argument("--port", type=int, default=8000)
    p_connect = sub.add_parser("connect")
    p_connect.add_argument("file")
    args = parser.parse_args(argv)
    if args.cmd == "serve":
        serve(args.port)
        return 0
    return connect(args.file)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

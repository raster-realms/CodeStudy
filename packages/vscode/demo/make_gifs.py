"""Turns the recorded frames (demo/.frames/<name>/) into GIFs for the README (docs/media/<name>.gif).

    python demo/make_gifs.py [name ...]

Each frame shows for as long as it was on screen, divided by the scene's SPEED (long AI waits are time-lapsed);
identical frames merge, and a frame never shows longer than MAX_HOLD.
"""
import os
import sys

from PIL import Image, ImageChops

HERE = os.path.dirname(os.path.abspath(__file__))
FRAMES = os.path.join(HERE, ".frames")
OUT = os.path.abspath(os.path.join(HERE, "..", "..", "..", "docs", "media"))

WIDTH = 1000  # px; the README shows it at full width
SPEED = {"explain": 2.8}  # time-lapse factor per scene (default 1): Explain waits on the AI
MAX_HOLD = 2.5  # seconds


def frames_of(name):
    folder = os.path.join(FRAMES, name)
    files = sorted(f for f in os.listdir(folder) if f.endswith(".png"))
    times = [int(f.split("_")[1].split(".")[0]) / 1000 for f in files]
    return [os.path.join(folder, f) for f in files], times


def has_toast(img):
    """A Windows notification (bottom right, teal or dark grey card) over the recording: never publish those frames."""
    w, h = img.size
    card = img.crop((w - 370, h - 190, w - 30, h - 30)).resize((1, 1), Image.BOX).getpixel((0, 0))
    r, g, b = card
    return (g > r + 40 and b > r + 40) or False


def is_vscode(img):
    """The demo VS Code is in front: its dark title bar spans the top. Anything else (the desktop, another window)
    could show private things, so such frames are never published."""
    bar = img.crop((0, 0, img.width, 28)).convert("L")
    dark = sum(1 for v in bar.getdata() if v < 60)
    return dark > 0.85 * bar.width * bar.height


def make(name):
    paths, times = frames_of(name)
    speed = SPEED.get(name, 1.0)
    shown, holds = [], []
    previous = None
    dropped = 0
    for p in paths:
        if not is_vscode(Image.open(p).convert("RGB")):
            # Don't make a GIF at all: a scene with other windows in it has to be recorded again.
            print(f"{name}: not made, {os.path.basename(p)} isn't the demo VS Code (another window was in front)")
            return
    for i, p in enumerate(paths):
        img = Image.open(p).convert("RGB")
        if has_toast(img):
            dropped += 1
            continue
        img = img.resize((WIDTH, round(img.height * WIDTH / img.width)), Image.LANCZOS)
        lasted = ((times[i + 1] if i + 1 < len(times) else times[i] + 1) - times[i]) / speed
        if previous is not None and not ImageChops.difference(img, previous).getbbox():
            holds[-1] += lasted
            continue
        shown.append(img)
        holds.append(lasted)
        previous = img
    holds = [min(h, MAX_HOLD) for h in holds]
    holds[-1] = MAX_HOLD  # rest on the last frame before looping
    # One shared palette keeps colours steady from frame to frame.
    palette = shown[len(shown) // 2].quantize(colors=255, method=Image.Quantize.MEDIANCUT)
    gif = [f.quantize(palette=palette, dither=Image.Dither.NONE) for f in shown]
    os.makedirs(OUT, exist_ok=True)
    target = os.path.join(OUT, f"{name}.gif")
    gif[0].save(target, save_all=True, append_images=gif[1:], duration=[max(20, round(h * 1000)) for h in holds], loop=0, optimize=True)
    print(f"{target}: {len(gif)} frames, {sum(holds):.1f} s, {os.path.getsize(target) / 1e6:.1f} MB, {dropped} dropped (notification)")


def make_png(name):
    """A screenshot: the last frame of a short take, checked like the GIFs, as docs/media/<name>.png."""
    paths, _ = frames_of(name)
    img = Image.open(paths[-1]).convert("RGB")
    if not is_vscode(img) or has_toast(img):
        print(f"{name}: not made, the last frame shows another window or a notification")
        return
    img = img.resize((WIDTH, round(img.height * WIDTH / img.width)), Image.LANCZOS)
    os.makedirs(OUT, exist_ok=True)
    target = os.path.join(OUT, f"{name}.png")
    img.save(target, optimize=True)
    print(f"{target}: {os.path.getsize(target) / 1e3:.0f} kB")


if __name__ == "__main__":
    args = sys.argv[1:]
    if args[:1] == ["--png"]:
        for n in args[1:]:
            make_png(n)
    else:
        for n in args or sorted(os.listdir(FRAMES)):
            make(n)

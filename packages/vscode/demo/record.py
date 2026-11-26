"""Screen recorder for the README's GIFs (see run.mjs). Windows only.

Grabs the screen's work area (the maximized demo VS Code, without the taskbar) into demo/.frames/<name>/, with the
mouse pointer drawn in. Two ways to start and stop a take:

- F9: you drive. Press F9 to start a take (one beep), F9 again to stop (two beeps). Takes are named take-1, take-2…
- demo/.control/recording.json ({"name", "fps"}): the scripted scenes (scenes.cjs) write it and delete it.

    python demo/record.py
"""
import ctypes
import json
import os
import shutil
import time
import winsound
from ctypes import wintypes

from PIL import ImageDraw, ImageGrab

HERE = os.path.dirname(os.path.abspath(__file__))
CONTROL = os.path.join(HERE, ".control", "recording.json")
FRAMES = os.path.join(HERE, ".frames")
FPS = 8  # for F9 takes
VK_F9 = 0x78

ctypes.windll.shcore.SetProcessDpiAwareness(2)  # real pixels, not scaled ones
user32 = ctypes.windll.user32


def work_area():
    rect = wintypes.RECT()
    user32.SystemParametersInfoW(0x30, 0, ctypes.byref(rect), 0)  # SPI_GETWORKAREA
    return (rect.left, rect.top, rect.right, rect.bottom)


def read_control():
    try:
        with open(CONTROL, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def f9_pressed():
    """True once per press of F9 (the low bit says it was pressed since the last check)."""
    return bool(user32.GetAsyncKeyState(VK_F9) & 0x0001)


def draw_pointer(frame, box):
    """Screen grabs leave the mouse pointer out: draw an arrow where it is."""
    pt = wintypes.POINT()
    user32.GetCursorPos(ctypes.byref(pt))
    x, y = pt.x - box[0], pt.y - box[1]
    if not (0 <= x < frame.width and 0 <= y < frame.height):
        return
    arrow = [(0, 0), (0, 17), (4, 13), (7, 20), (10, 19), (7, 12), (12, 12)]
    d = ImageDraw.Draw(frame)
    d.polygon([(x + ax, y + ay) for ax, ay in arrow], fill="white", outline="black")


def record(name, fps, still_on):
    out = os.path.join(FRAMES, name)
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out)
    box = work_area()
    print(f"record.py: recording {name} at {fps} fps")
    n, start = 0, time.time()
    while still_on():
        due = start + n / fps
        if time.time() < due:
            time.sleep(due - time.time())
        frame = ImageGrab.grab(bbox=box)
        draw_pointer(frame, box)
        frame.save(os.path.join(out, f"{n:05d}_{int((time.time() - start) * 1000):07d}.png"))
        n += 1
    print(f"record.py: {name} done, {n} frames")


def main():
    print("record.py: F9 starts and stops a take (Ctrl+C to quit)")
    f9_pressed()  # forget presses from before
    take = len([d for d in os.listdir(FRAMES) if d.startswith("take-")]) if os.path.isdir(FRAMES) else 0
    while True:
        if f9_pressed():
            take += 1
            winsound.Beep(880, 150)
            record(f"take-{take}", FPS, lambda: not f9_pressed())
            winsound.Beep(660, 120)
            winsound.Beep(660, 120)
            continue
        scene = read_control()
        if scene:
            record(scene["name"], float(scene.get("fps", 5)), lambda: os.path.exists(CONTROL))
            continue
        time.sleep(0.05)


if __name__ == "__main__":
    main()

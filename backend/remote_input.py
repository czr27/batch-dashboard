"""Windows native mouse & keyboard input injection via ctypes user32."""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import time
from typing import Dict

user32 = ctypes.WinDLL("user32", use_last_error=True)

INPUT_KEYBOARD = 1
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [("ki", KEYBDINPUT), ("padding", ctypes.c_ubyte * 32)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("union", _INPUT_UNION)]


def _send_unicode_char(ch: str) -> None:
    """Send any printable Unicode character (@, !, #, ￥, Chinese, etc.) via SendInput."""
    for code_unit in ch.encode("utf-16-le"):
        pass
    utf16 = ch.encode("utf-16-le")
    inputs = []
    for i in range(0, len(utf16), 2):
        code = int.from_bytes(utf16[i : i + 2], "little")
        inp_down = INPUT(type=INPUT_KEYBOARD)
        inp_down.union.ki = KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE, time=0, dwExtraInfo=0)
        inp_up = INPUT(type=INPUT_KEYBOARD)
        inp_up.union.ki = KEYBDINPUT(
            wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time=0, dwExtraInfo=0
        )
        inputs.extend([inp_down, inp_up])
    if inputs:
        arr = (INPUT * len(inputs))(*inputs)
        user32.SendInput(len(inputs), arr, ctypes.sizeof(INPUT))

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79

MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_WHEEL = 0x0800

KEYEVENTF_KEYUP = 0x0002

VK_SHIFT = 0x10
VK_CONTROL = 0x11
VK_MENU = 0x12  # Alt

SPECIAL_KEY_MAP: Dict[str, int] = {
    "Backspace": 0x08,
    "Tab": 0x09,
    "Enter": 0x0D,
    "Escape": 0x1B,
    " ": 0x20,
    "Space": 0x20,
    "PageUp": 0x21,
    "PageDown": 0x22,
    "End": 0x23,
    "Home": 0x24,
    "ArrowLeft": 0x25,
    "ArrowUp": 0x26,
    "ArrowRight": 0x27,
    "ArrowDown": 0x28,
    "Insert": 0x2D,
    "Delete": 0x2E,
    "F1": 0x70,
    "F2": 0x71,
    "F3": 0x72,
    "F4": 0x73,
    "F5": 0x74,
    "F6": 0x75,
    "F7": 0x76,
    "F8": 0x77,
    "F9": 0x78,
    "F10": 0x79,
    "F11": 0x7A,
    "F12": 0x7B,
}

OEM_CHAR_MAP: Dict[str, int] = {
    ";": 0xBA,
    ":": 0xBA,
    "=": 0xBB,
    "+": 0xBB,
    ",": 0xBC,
    "<": 0xBC,
    "-": 0xBD,
    "_": 0xBD,
    ".": 0xBE,
    ">": 0xBE,
    "/": 0xBF,
    "?": 0xBF,
    "`": 0xC0,
    "~": 0xC0,
    "[": 0xDB,
    "{": 0xDB,
    "\\": 0xDC,
    "|": 0xDC,
    "]": 0xDD,
    "}": 0xDD,
    "'": 0xDE,
    '"': 0xDE,
}


def _norm_to_screen_xy(nx: float, ny: float) -> tuple[int, int]:
    vx = user32.GetSystemMetrics(SM_XVIRTUALSCREEN)
    vy = user32.GetSystemMetrics(SM_YVIRTUALSCREEN)
    vw = max(1, user32.GetSystemMetrics(SM_CXVIRTUALSCREEN))
    vh = max(1, user32.GetSystemMetrics(SM_CYVIRTUALSCREEN))
    nx = max(0.0, min(1.0, float(nx)))
    ny = max(0.0, min(1.0, float(ny)))
    return int(vx + nx * vw), int(vy + ny * vh)


def perform_mouse_click(nx: float, ny: float, button: str = "left") -> None:
    x, y = _norm_to_screen_xy(nx, ny)
    user32.SetCursorPos(x, y)
    time.sleep(0.01)
    if button == "right":
        user32.mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, 0)
        time.sleep(0.02)
        user32.mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, 0)
    else:
        user32.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
        time.sleep(0.02)
        user32.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)


def perform_mouse_wheel(nx: float, ny: float, delta: int) -> None:
    x, y = _norm_to_screen_xy(nx, ny)
    user32.SetCursorPos(x, y)
    # Windows WHEEL_DELTA is 120 per notch
    wheel_amount = -120 if delta > 0 else 120
    user32.mouse_event(MOUSEEVENTF_WHEEL, 0, 0, wheel_amount, 0)


def _resolve_vk(key: str) -> int | None:
    if key in SPECIAL_KEY_MAP:
        return SPECIAL_KEY_MAP[key]
    if len(key) == 1:
        ch = key.upper()
        if "A" <= ch <= "Z" or "0" <= ch <= "9":
            return ord(ch)
        if key in OEM_CHAR_MAP:
            return OEM_CHAR_MAP[key]
    return None


def perform_key_press(
    key: str,
    ctrl: bool = False,
    alt: bool = False,
    shift: bool = False,
) -> None:
    # For any printable single character without Ctrl/Alt (e.g. @, !, #, ￥, Chinese),
    # use SendInput KEYEVENTF_UNICODE so every symbol works regardless of keyboard layout.
    if len(key) == 1 and not ctrl and not alt:
        _send_unicode_char(key)
        return

    vk = _resolve_vk(key)
    if vk is None:
        return

    if ctrl:
        user32.keybd_event(VK_CONTROL, 0, 0, 0)
    if alt:
        user32.keybd_event(VK_MENU, 0, 0, 0)
    if shift:
        user32.keybd_event(VK_SHIFT, 0, 0, 0)

    user32.keybd_event(vk, 0, 0, 0)
    time.sleep(0.01)
    user32.keybd_event(vk, 0, KEYEVENTF_KEYUP, 0)

    if shift:
        user32.keybd_event(VK_SHIFT, 0, KEYEVENTF_KEYUP, 0)
    if alt:
        user32.keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, 0)
    if ctrl:
        user32.keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, 0)

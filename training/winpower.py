"""Windows helpers for long unattended runs.

full_speed(): opts the current process out of power throttling (EcoQoS). Hidden processes
started through WMI otherwise get scheduled like background work on the E-cores; in the
Birmingham runs that cost about 25% of self-play speed.
keep_awake(): stops the PC from sleeping while this process runs (replaces keep-awake.ps1).
"""

import ctypes
import sys


class _ThrottleState(ctypes.Structure):
    _fields_ = [("Version", ctypes.c_ulong), ("ControlMask", ctypes.c_ulong), ("StateMask", ctypes.c_ulong)]


def full_speed():
    if sys.platform != "win32":
        return False
    k = ctypes.windll.kernel32
    # PROCESS_POWER_THROTTLING_EXECUTION_SPEED | IGNORE_TIMER_RESOLUTION, state 0 = never throttle
    state = _ThrottleState(1, 0x1 | 0x4, 0)
    ok = k.SetProcessInformation(k.GetCurrentProcess(), 4, ctypes.byref(state), ctypes.sizeof(state))
    # ABOVE_NORMAL would starve the desktop; NORMAL is enough once throttling is off.
    k.SetPriorityClass(k.GetCurrentProcess(), 0x20)
    return bool(ok)


def keep_awake():
    if sys.platform == "win32":
        # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)

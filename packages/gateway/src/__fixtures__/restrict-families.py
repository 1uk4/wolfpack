import ctypes
import os
import platform
import socket
import struct
import sys

arch, socket_call = {"x86_64": (0xC000003E, 41), "aarch64": (0xC00000B7, 198)}[platform.machine()]
allowed = [getattr(socket, name) for name in sys.argv[1].split()]

LOAD, JUMP_IF_EQUAL, RETURN = 0x20, 0x15, 0x06
ALLOW, KILL, ERRNO = 0x7FFF0000, 0x80000000, 0x00050000
step = lambda code, k, yes=0, no=0: struct.pack("HBBI", code, yes, no, k)
program = [
    step(LOAD, 4),
    step(JUMP_IF_EQUAL, arch, yes=1),
    step(RETURN, KILL),
    step(LOAD, 0),
    step(JUMP_IF_EQUAL, socket_call, yes=1),
    step(RETURN, ALLOW),
    step(LOAD, 16),
    *[step(JUMP_IF_EQUAL, family, yes=len(allowed) - i) for i, family in enumerate(allowed)],
    step(RETURN, ERRNO | 97),
    step(RETURN, ALLOW),
]


class Program(ctypes.Structure):
    _fields_ = [("length", ctypes.c_ushort), ("filter", ctypes.c_char_p)]


libc = ctypes.CDLL(None, use_errno=True)
no_new_privileges, set_seccomp, filter_mode = 38, 22, 2
compiled = Program(len(program), b"".join(program))
if libc.prctl(no_new_privileges, 1, 0, 0, 0) or libc.prctl(set_seccomp, filter_mode, ctypes.byref(compiled), 0, 0):
    sys.exit(f"the address family filter was not installed: errno {ctypes.get_errno()}")
os.execv(sys.argv[2], sys.argv[2:])

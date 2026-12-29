"""Console Windows du serveur : un clic dedans ne doit pas le figer.

En mode QuickEdit, un clic commence une selection et suspend tout ce qui ecrit dans la
console, jusqu'a Entree ou Echap. uvicorn journalise chaque requete : il se fige avec.
"""

import os
from contextlib import contextmanager

QUICKEDIT = 0x0040
EXTENDED_FLAGS = 0x0080     # sans lui, Windows ignore le retrait de QUICKEDIT


def mode_sans_quickedit(mode):
    return (mode & ~QUICKEDIT) | EXTENDED_FLAGS


@contextmanager
def sans_quickedit():
    """Coupe QuickEdit le temps du bloc, puis rend son mode a la console. Sans effet
    hors Windows, ou sans console (sortie redirigee, service)."""
    if os.name != 'nt':
        yield
        return
    import ctypes
    import msvcrt
    try:
        entree = os.open('CONIN$', os.O_RDWR)     # open() refuse : pas de position
    except OSError:
        yield
        return
    try:
        noyau = ctypes.WinDLL('kernel32')
        poignee = ctypes.c_void_p(msvcrt.get_osfhandle(entree))
        mode = ctypes.c_uint32()
        lu = bool(noyau.GetConsoleMode(poignee, ctypes.byref(mode)))
        if lu:
            noyau.SetConsoleMode(poignee, mode_sans_quickedit(mode.value))
        try:
            yield
        finally:
            if lu:
                noyau.SetConsoleMode(poignee, mode.value)
    finally:
        os.close(entree)

"""Lance tools/lire-outlook.ps1 et rend sa lecture. Ne modifie jamais Outlook.

Outlook classique, sous Windows : le script passe par COM, sur l'instance deja ouverte.
"""

import json
import os
import subprocess
import tempfile

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools", "lire-outlook.ps1")
DELAI = 120             # secondes ; environ 6 en temps normal
CODE_FERME = 3


class ErreurOutlook(Exception):
    """La lecture a echoue ; le message est destine a l'utilisateur."""


class OutlookFerme(ErreurOutlook):
    pass


def lire():
    """{debut, fin, erreurs, evenements}, voir le script. Leve ErreurOutlook."""
    with tempfile.TemporaryDirectory() as dossier:
        sortie = os.path.join(dossier, "agenda.json")
        try:
            fini = subprocess.run(
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                 "-File", SCRIPT, "-Sortie", sortie],
                capture_output=True, text=True, errors="replace", timeout=DELAI,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except subprocess.TimeoutExpired:
            raise ErreurOutlook("Outlook n'a pas répondu en %d s." % DELAI)
        except OSError as erreur:
            raise ErreurOutlook("PowerShell n'a pas pu être lancé : %s" % erreur)
        if fini.returncode == CODE_FERME:
            raise OutlookFerme("Outlook est fermé : l'agenda n'a pas été lu.")
        if fini.returncode != 0:
            raise ErreurOutlook("Lecture d'Outlook impossible : %s" % (
                (fini.stderr or "").strip()[:500] or "code %d" % fini.returncode))
        try:
            with open(sortie, encoding="utf-8-sig") as f:
                lecture = json.load(f)
        except (OSError, ValueError):
            lecture = None
    if not isinstance(lecture, dict) or not isinstance(lecture.get("evenements"), list):
        raise ErreurOutlook("La lecture d'Outlook est incomplète ou illisible.")
    return lecture

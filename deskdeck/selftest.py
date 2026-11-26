"""Prova mouse e tastiera virtuali senza telefono: python -m deskdeck.selftest"""
import asyncio
import sys
import time

from .inputdev import Inputs

TEXT = "ciao, è così! @ # [] {} € perché"


def main():
    inp = Inputs()
    if not inp.ready:
        print("Errore:", inp.error)
        return 1
    print("Metti il cursore in una casella di testo (es. un editor). Parto fra 4 secondi...")
    time.sleep(4)
    for dx, dy in ((6, 0), (0, 6), (-6, 0), (0, -6)):
        for _ in range(15):
            inp.move(dx, dy)
            time.sleep(0.01)
    print("Il cursore dovrebbe aver disegnato un quadrato. Ora scrivo:", TEXT)
    asyncio.run(inp.type_text(TEXT))
    print("Fatto. Se il testo scritto è diverso da quello atteso, copia entrambi e mandameli.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

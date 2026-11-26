#!/usr/bin/env python3
"""Overlay presentazione: schermo nero a tutto schermo e puntatore laser rosso su schermo."""
import json
import sys
import threading

BACKEND = None
try:
    from PyQt6.QtCore import Qt, QTimer, QObject, pyqtSignal
    from PyQt6.QtGui import QColor, QPainter, QBrush, QRegion
    from PyQt6.QtWidgets import QApplication, QWidget
    BACKEND = "pyqt6"
except Exception:
    try:
        import tkinter as tk
        BACKEND = "tk"
    except Exception:
        BACKEND = None


if BACKEND == "pyqt6":
    class CmdBus(QObject):
        received = pyqtSignal(dict)

    class BlackOverlay(QWidget):
        def __init__(self, on_esc):
            super().__init__()
            self.on_esc = on_esc
            self.setWindowFlags(
                Qt.WindowType.FramelessWindowHint
                | Qt.WindowType.WindowStaysOnTopHint
                | Qt.WindowType.Tool
            )
            self.setStyleSheet("background-color: #000000;")

        def keyPressEvent(self, ev):
            if ev.key() == Qt.Key.Key_Escape:
                self.on_esc()

    class LaserOverlay(QWidget):
        def __init__(self):
            super().__init__()
            self.lx = 0.5
            self.ly = 0.5
            self.setWindowFlags(
                Qt.WindowType.FramelessWindowHint
                | Qt.WindowType.WindowStaysOnTopHint
                | Qt.WindowType.WindowTransparentForInput
                | Qt.WindowType.WindowDoesNotAcceptFocus
                | Qt.WindowType.Tool
            )
            self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
            self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
            self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivation, True)

        def set_pos(self, x, y):
            self.lx = max(0.0, min(1.0, float(x)))
            self.ly = max(0.0, min(1.0, float(y)))
            self.update()

        def paintEvent(self, _ev):
            p = QPainter(self)
            p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
            w = self.width()
            h = self.height()
            cx = int(self.lx * w)
            cy = int(self.ly * h)
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(QBrush(QColor(255, 59, 48, 95)))
            p.drawEllipse(cx - 22, cy - 22, 44, 44)
            p.setBrush(QBrush(QColor(255, 59, 48, 240)))
            p.drawEllipse(cx - 10, cy - 10, 20, 20)
            p.setBrush(QBrush(QColor(255, 220, 215, 255)))
            p.drawEllipse(cx - 4, cy - 4, 8, 8)

    app = QApplication(sys.argv)
    app.setQuitOnLastWindowClosed(False)
    bus = CmdBus()
    black_wins = []
    laser_wins = []

    def ensure_screens():
        screens = app.screens() or [app.primaryScreen()]
        if len(black_wins) != len(screens):
            for w in black_wins:
                w.close()
            for w in laser_wins:
                w.close()
            black_wins.clear()
            laser_wins.clear()
            for sc in screens:
                geo = sc.geometry()
                bw = BlackOverlay(lambda: hide_black())
                bw.setGeometry(geo)
                black_wins.append(bw)

                lw = LaserOverlay()
                lw.setGeometry(geo)
                try:
                    lw.setMask(QRegion())
                except Exception:
                    pass
                laser_wins.append(lw)

    def hide_black():
        for w in black_wins:
            w.hide()

    def handle_cmd(msg):
        ensure_screens()
        cmd = msg.get("cmd")
        if cmd == "black":
            on = bool(msg.get("on"))
            for w in black_wins:
                if on:
                    w.showFullScreen()
                    w.raise_()
                else:
                    w.hide()
        elif cmd == "laser":
            on = bool(msg.get("on", True))
            x = msg.get("x", 0.5)
            y = msg.get("y", 0.5)
            if on:
                for w in laser_wins:
                    w.set_pos(x, y)
                    if not w.isVisible():
                        w.showFullScreen()
                    w.raise_()
            else:
                for w in laser_wins:
                    w.hide()
        elif cmd == "laser_off":
            for w in laser_wins:
                w.hide()
        elif cmd == "quit":
            app.quit()

    bus.received.connect(handle_cmd)

    def stdin_reader():
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
                bus.received.emit(msg)
            except Exception:
                continue
        bus.received.emit({"cmd": "quit"})

    threading.Thread(target=stdin_reader, daemon=True).start()
    QTimer.singleShot(50, lambda: (sys.stdout.write(json.dumps({"ready": True, "backend": "pyqt6"}) + "\n"), sys.stdout.flush()))
    app.exec()

elif BACKEND == "tk":
    root = tk.Tk()
    root.withdraw()
    sw = root.winfo_screenwidth()
    sh = root.winfo_screenheight()

    black_win = tk.Toplevel(root)
    black_win.configure(bg="black")
    black_win.attributes("-fullscreen", True)
    black_win.attributes("-topmost", True)
    black_win.withdraw()

    laser_win = tk.Toplevel(root)
    laser_win.overrideredirect(True)
    laser_win.attributes("-topmost", True)
    laser_win.configure(bg="#ff3b30")
    laser_win.withdraw()

    def handle_tk(msg):
        cmd = msg.get("cmd")
        if cmd == "black":
            if msg.get("on"):
                black_win.deiconify()
                black_win.lift()
            else:
                black_win.withdraw()
        elif cmd == "laser":
            if msg.get("on", True):
                px = int(max(0.0, min(1.0, float(msg.get("x", 0.5)))) * sw) - 10
                py = int(max(0.0, min(1.0, float(msg.get("y", 0.5)))) * sh) - 10
                laser_win.geometry(f"20x20+{px}+{py}")
                laser_win.deiconify()
                laser_win.lift()
            else:
                laser_win.withdraw()
        elif cmd == "laser_off":
            laser_win.withdraw()
        elif cmd == "quit":
            root.quit()

    def reader():
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
                root.after(0, handle_tk, msg)
            except Exception:
                continue
        root.after(0, root.quit)

    threading.Thread(target=reader, daemon=True).start()
    sys.stdout.write(json.dumps({"ready": True, "backend": "tk"}) + "\n")
    sys.stdout.flush()
    root.mainloop()
else:
    sys.stdout.write(json.dumps({"ready": False, "error": "Installa python3-pyqt6 per schermo nero e puntatore laser"}) + "\n")
    sys.stdout.flush()
    sys.exit(1)

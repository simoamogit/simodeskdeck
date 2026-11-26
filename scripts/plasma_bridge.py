#!/usr/bin/env python3
"""Helper D-Bus persistente per KWin Scripting Wayland e Non Disturbare (KDE Plasma 6)."""
import json
import sys
import threading

BACKEND = None

try:
    import dbus
    import dbus.service
    import dbus.mainloop.glib
    from gi.repository import GLib
    BACKEND = "dbus-glib"
except Exception:
    try:
        from gi.repository import Gio, GLib
        BACKEND = "gio"
    except Exception:
        BACKEND = None


if BACKEND == "dbus-glib":
    dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
    bus = dbus.SessionBus()

    class BridgeService(dbus.service.Object):
        @dbus.service.method("io.github.deskdeck.Bridge", in_signature="s", out_signature="")
        def Report(self, payload):
            sys.stdout.write(json.dumps({"t": "report", "data": str(payload)}) + "\n")
            sys.stdout.flush()

    bus_name = dbus.service.BusName("io.github.deskdeck.Bridge", bus=bus)
    obj = BridgeService(bus, "/Bridge")
    dnd_cookie = None

    def set_dnd(active):
        global dnd_cookie
        try:
            proxy = bus.get_object("org.freedesktop.Notifications", "/org/freedesktop/Notifications")
            iface = dbus.Interface(proxy, "org.freedesktop.Notifications")
            if active and dnd_cookie is None:
                dnd_cookie = int(iface.Inhibit("DeskDeck", "Non disturbare da telefono", {}))
            elif not active and dnd_cookie is not None:
                iface.UnInhibit(dbus.UInt32(dnd_cookie))
                dnd_cookie = None
            return True, None
        except Exception as exc:
            return False, str(exc)

    def stdin_loop(loop):
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
            except Exception:
                continue
            if cmd.get("cmd") == "dnd":
                ok, err = set_dnd(bool(cmd.get("on")))
                sys.stdout.write(json.dumps({"t": "dnd_ack", "ok": ok, "on": bool(cmd.get("on")), "error": err}) + "\n")
                sys.stdout.flush()
        GLib.idle_add(loop.quit)

    loop = GLib.MainLoop()
    threading.Thread(target=stdin_loop, args=(loop,), daemon=True).start()
    sys.stdout.write(json.dumps({"ready": True, "backend": BACKEND}) + "\n")
    sys.stdout.flush()
    loop.run()

elif BACKEND == "gio":
    INTROSPECTION = """
    <node>
      <interface name='io.github.deskdeck.Bridge'>
        <method name='Report'>
          <arg type='s' name='payload' direction='in'/>
        </method>
      </interface>
    </node>
    """
    node_info = Gio.DBusNodeInfo.new_for_xml(INTROSPECTION)
    dnd_cookie = None
    conn_ref = [None]

    def on_method_call(connection, sender, object_path, interface_name, method_name, parameters, invocation):
        if method_name == "Report":
            payload = parameters.unpack()[0]
            sys.stdout.write(json.dumps({"t": "report", "data": str(payload)}) + "\n")
            sys.stdout.flush()
            invocation.return_value(None)

    def on_bus_acquired(connection, name):
        conn_ref[0] = connection
        connection.register_object(
            "/Bridge",
            node_info.interfaces[0],
            on_method_call,
            None,
            None,
        )

    def set_dnd(active):
        global dnd_cookie
        conn = conn_ref[0]
        if conn is None:
            return False, "No D-Bus connection"
        try:
            if active and dnd_cookie is None:
                res = conn.call_sync(
                    "org.freedesktop.Notifications",
                    "/org/freedesktop/Notifications",
                    "org.freedesktop.Notifications",
                    "Inhibit",
                    GLib.Variant("(ssa{sv})", ("DeskDeck", "Non disturbare da telefono", {})),
                    GLib.VariantType("(u)"),
                    Gio.DBusCallFlags.NONE,
                    1500,
                    None,
                )
                dnd_cookie = int(res.unpack()[0])
            elif not active and dnd_cookie is not None:
                conn.call_sync(
                    "org.freedesktop.Notifications",
                    "/org/freedesktop/Notifications",
                    "org.freedesktop.Notifications",
                    "UnInhibit",
                    GLib.Variant("(u)", (dnd_cookie,)),
                    None,
                    Gio.DBusCallFlags.NONE,
                    1500,
                    None,
                )
                dnd_cookie = None
            return True, None
        except Exception as exc:
            return False, str(exc)

    loop = GLib.MainLoop()
    owner_id = Gio.bus_own_name(
        Gio.BusType.SESSION,
        "io.github.deskdeck.Bridge",
        Gio.BusNameOwnerFlags.REPLACE,
        on_bus_acquired,
        lambda c, n: (sys.stdout.write(json.dumps({"ready": True, "backend": BACKEND}) + "\n"), sys.stdout.flush()),
        lambda c, n: None,
    )

    def stdin_loop():
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
            except Exception:
                continue
            if cmd.get("cmd") == "dnd":
                ok, err = set_dnd(bool(cmd.get("on")))
                sys.stdout.write(json.dumps({"t": "dnd_ack", "ok": ok, "on": bool(cmd.get("on")), "error": err}) + "\n")
                sys.stdout.flush()
        GLib.idle_add(loop.quit)

    threading.Thread(target=stdin_loop, daemon=True).start()
    loop.run()
    Gio.bus_unown_name(owner_id)
else:
    sys.stdout.write(json.dumps({"ready": False, "error": "Installa python3-dbus o python3-gi per controllo finestre Plasma 6"}) + "\n")
    sys.stdout.flush()
    sys.exit(1)

// The AT-SPI helper for Linux, run with the system python3 (needs python3-gi and
// gir1.2-atspi-2.0, which GNOME, KDE and most desktops already have). It reads and drives the
// accessibility tree of the app in front, the Linux counterpart of macctl's AXUIElement code.
// Roles come back as macOS AX role names so axFormat and the voice planner need no changes.
//
// The idea of reading controls over AT-SPI comes from opensky (MIT, Copyright (c) 2026 Saad Kamal
// and Opensky contributors), which uses the D-Bus wire protocol directly. This script is written
// from scratch on the higher-level Atspi bindings and does not copy opensky's code.
//
// Protocol: one JSON object per line on stdin ({id, cmd, args}), one per line on stdout
// ({id, ok, result|error}). Refs ("a<generation>.<index>") stay valid until the next tree.

export const ATSPI_SCRIPT = String.raw`
import json, sys, warnings
warnings.simplefilter('ignore')
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi

Atspi.set_timeout(800, 3000)

# Qt apps build their accessibility tree only when the session says assistive technology is on
# (what a screen reader does). Best effort. Chromium/Electron apps ignore this at runtime; the
# helper starts them with --force-renderer-accessibility instead.
def enable_session_a11y():
    try:
        from gi.repository import Gio, GLib
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        bus.call_sync('org.a11y.Bus', '/org/a11y/bus', 'org.freedesktop.DBus.Properties', 'Set',
                      GLib.Variant('(ssv)', ('org.a11y.Status', 'IsEnabled', GLib.Variant('b', True))),
                      None, Gio.DBusCallFlags.NONE, 1000, None)
    except Exception:
        pass

enable_session_a11y()

ROLES = {
    'push button': 'AXButton', 'toggle button': 'AXCheckBox', 'check box': 'AXCheckBox',
    'radio button': 'AXRadioButton', 'entry': 'AXTextField', 'text': 'AXTextField',
    'password text': 'AXSecureTextField', 'combo box': 'AXComboBox', 'menu item': 'AXMenuItem',
    'check menu item': 'AXMenuItem', 'radio menu item': 'AXMenuItem', 'tearoff menu item': 'AXMenuItem',
    'menu': 'AXMenu', 'menu bar': 'AXMenuBar', 'page tab': 'AXTab', 'page tab list': 'AXTabGroup',
    'link': 'AXLink', 'label': 'AXStaticText', 'static': 'AXStaticText', 'caption': 'AXStaticText',
    'frame': 'AXWindow', 'window': 'AXWindow', 'dialog': 'AXDialog', 'alert': 'AXDialog',
    'file chooser': 'AXDialog', 'color chooser': 'AXDialog', 'tool bar': 'AXToolbar',
    'panel': 'AXGroup', 'filler': 'AXGroup', 'section': 'AXGroup', 'form': 'AXGroup', 'grouping': 'AXGroup',
    'scroll pane': 'AXScrollArea', 'viewport': 'AXScrollArea', 'table': 'AXTable', 'tree table': 'AXTable',
    'tree': 'AXOutline', 'table row': 'AXRow', 'list item': 'AXRow', 'tree item': 'AXRow',
    'table cell': 'AXCell', 'list': 'AXList', 'list box': 'AXList', 'image': 'AXImage', 'icon': 'AXImage',
    'document web': 'AXWebArea', 'document frame': 'AXWebArea', 'heading': 'AXHeading', 'slider': 'AXSlider',
    'spin button': 'AXIncrementor', 'split pane': 'AXSplitGroup', 'paragraph': 'AXStaticText',
    'status bar': 'AXGroup', 'separator': 'AXSplitter', 'scroll bar': 'AXScrollBar', 'progress bar': 'AXProgressIndicator',
    'application': 'AXApplication',
}
TEXT = {'AXTextField', 'AXTextArea', 'AXComboBox', 'AXIncrementor'}
NUMERIC = {'AXSlider', 'AXIncrementor', 'AXProgressIndicator'}
PRESS = ('click', 'press', 'activate', 'toggle', 'jump', 'open')

refs = {}
generation = 0

def safe(f, default=None):
    try:
        return f()
    except Exception:
        return default

def ax_role(obj, states):
    name = safe(obj.get_role_name, '') or ''
    role = ROLES.get(name)
    if role == 'AXTextField' and states.contains(Atspi.StateType.MULTI_LINE):
        role = 'AXTextArea'
    if not role:
        role = 'AX' + ''.join(w.capitalize() for w in name.split()) if name else 'AXUnknown'
    return role

def actions_of(obj):
    out = []
    n = safe(obj.get_n_actions, 0) or 0
    for i in range(min(n, 8)):
        nm = (safe(lambda: obj.get_action_name(i), '') or '').lower()
        if nm:
            out.append('AXPress' if nm in PRESS else nm)
    return out

def text_value(obj, role):
    if role == 'AXSecureTextField':
        return None
    if role in TEXT:
        n = safe(lambda: Atspi.Text.get_character_count(obj), 0) or 0
        if n > 0:
            return safe(lambda: Atspi.Text.get_text(obj, 0, min(n, 400)))
    if role in NUMERIC:
        v = safe(lambda: Atspi.Value.get_current_value(obj))
        if v is not None:
            return str(round(v, 3))
    return None

def frame_of(obj):
    e = safe(lambda: obj.get_extents(Atspi.CoordType.SCREEN))
    if not e or e.width <= 0 or e.height <= 0:
        return None
    return {'x': e.x, 'y': e.y, 'width': e.width, 'height': e.height}

def apps():
    d = Atspi.get_desktop(0)
    for i in range(safe(d.get_child_count, 0) or 0):
        a = safe(lambda: d.get_child_at_index(i))
        if a is not None:
            yield a

def find_app(query, pid):
    q = (query or '').strip().lower()
    found = []
    for a in apps():
        name = (safe(a.get_name, '') or '')
        apid = safe(a.get_process_id, 0) or 0
        if q:
            if q.isdigit() and int(q) == apid:
                return a
            if q == name.lower() or (len(q) > 2 and q in name.lower()):
                found.append(a)
        elif pid and apid == pid:
            found.append(a)
    if not found:
        return None
    # Prefer the one with an active window.
    for a in found:
        if active_window(a) is not None:
            return a
    return found[0]

def active_window(app):
    first = None
    for i in range(safe(app.get_child_count, 0) or 0):
        w = safe(lambda: app.get_child_at_index(i))
        if w is None:
            continue
        st = safe(w.get_state_set)
        if st is None:
            continue
        if st.contains(Atspi.StateType.ACTIVE):
            return w
        if first is None and st.contains(Atspi.StateType.SHOWING):
            first = w
    return first

def ax_tree(args):
    global generation, refs
    app = find_app(args.get('app', ''), int(args.get('pid') or 0))
    if app is None:
        raise Exception('No accessible app found. The app may not expose AT-SPI (enable accessibility, or for Chromium/Electron apps start them with --force-renderer-accessibility).')
    # This process lives across calls but runs no event loop, so libatspi's cache goes stale
    # (text, states, children). Read the app fresh each time.
    safe(app.clear_cache)
    max_depth = int(args.get('maxDepth', 25))
    max_nodes = int(args.get('maxNodes', 600))
    root = active_window(app) if args.get('windowOnly', True) else app
    if root is None:
        root = app
    generation += 1
    refs = {}
    nodes = []
    truncated = False
    stack = [(root, 0)]
    while stack:
        obj, depth = stack.pop()
        if len(nodes) >= max_nodes:
            truncated = True
            break
        states = safe(obj.get_state_set)
        if states is None:
            continue
        if obj is not root and not states.contains(Atspi.StateType.SHOWING):
            continue
        role = ax_role(obj, states)
        ref = 'a%d.%d' % (generation, len(nodes))
        refs[ref] = obj
        node = {'ref': ref, 'depth': depth, 'role': role}
        if not (states.contains(Atspi.StateType.SENSITIVE) or states.contains(Atspi.StateType.ENABLED)):
            node['enabled'] = False
        if states.contains(Atspi.StateType.FOCUSED):
            node['focused'] = True
        if states.contains(Atspi.StateType.SELECTED) or states.contains(Atspi.StateType.CHECKED):
            node['selected'] = True
        name = safe(obj.get_name, '')
        if name:
            node['title'] = name[:300]
        desc = safe(obj.get_description, '')
        if desc and desc != name:
            node['description'] = desc[:300]
        v = text_value(obj, role)
        if v:
            node['value'] = v
        f = frame_of(obj)
        if f:
            node['frame'] = f
        acts = actions_of(obj)
        if acts:
            node['actions'] = acts
        nodes.append(node)
        if depth >= max_depth:
            continue
        n = safe(obj.get_child_count, 0) or 0
        kids = []
        for i in range(min(n, 500)):
            c = safe(lambda: obj.get_child_at_index(i))
            if c is not None:
                kids.append((c, depth + 1))
        stack.extend(reversed(kids))
    name = safe(app.get_name, '') or ''
    return {'app': {'name': name, 'pid': safe(app.get_process_id, 0) or 0, 'bundleId': name},
            'nodes': nodes, 'truncated': truncated}

def do_named(obj, names):
    n = safe(obj.get_n_actions, 0) or 0
    for want in names:
        for i in range(n):
            if (safe(lambda: obj.get_action_name(i), '') or '').lower() == want:
                return bool(obj.do_action(i))
    return None

def ax_action(args):
    ref = args.get('ref', '')
    obj = refs.get(ref)
    if obj is None:
        raise Exception('Unknown or stale ref %s. Read the tree again.' % ref)
    action = args.get('action', '')
    value = args.get('value')
    if action == 'press':
        r = do_named(obj, PRESS)
        if r is None:
            n = safe(obj.get_n_actions, 0) or 0
            if n == 0:
                raise Exception('This element has no press action. Click its coordinates instead.')
            r = bool(obj.do_action(0))
        return {'message': 'pressed' if r else 'press sent'}
    if action in ('focus', 'raise'):
        if not safe(obj.grab_focus, False):
            raise Exception('Could not focus this element.')
        return {'message': 'focused'}
    if action == 'set_value':
        v = '' if value is None else str(value)
        if safe(lambda: Atspi.EditableText.set_text_contents(obj, v), None):
            return {'message': 'value set'}
        try:
            if Atspi.Value.set_current_value(obj, float(v)):
                return {'message': 'value set'}
        except Exception:
            pass
        raise Exception('This element does not take a value. Focus it and type instead.')
    if action in ('increment', 'decrement'):
        cur = safe(lambda: Atspi.Value.get_current_value(obj))
        if cur is None:
            raise Exception('This element has no numeric value.')
        step = safe(obj.get_minimum_increment, 0) or 1
        Atspi.Value.set_current_value(obj, cur + (step if action == 'increment' else -step))
        return {'message': action + 'ed'}
    if action == 'show_menu':
        r = do_named(obj, ('showmenu', 'show menu', 'menu', 'expand or contract'))
        if r is None:
            raise Exception('This element has no menu action. Right-click it instead.')
        return {'message': 'menu shown'}
    if action in ('confirm', 'cancel'):
        r = do_named(obj, ('activate',) if action == 'confirm' else ('cancel', 'close'))
        if r is None:
            raise Exception('This element has no %s action.' % action)
        return {'message': action}
    raise Exception('Unknown action ' + action)

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
    except Exception:
        continue
    rid = req.get('id', 0)
    try:
        cmd = req.get('cmd')
        args = req.get('args') or {}
        if cmd == 'ping':
            res = 'pong'
        elif cmd == 'ax_tree':
            res = ax_tree(args)
        elif cmd == 'ax_action':
            res = ax_action(args)
        else:
            raise Exception('Unknown command ' + str(cmd))
        out = {'id': rid, 'ok': True, 'result': res}
    except Exception as e:
        out = {'id': rid, 'ok': False, 'error': str(e) or e.__class__.__name__}
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + '\n')
    sys.stdout.flush()
`

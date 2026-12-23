// Stand-in desktop shell for headless Linux tests of 定时任务 (test/smoke/scheduler-e2e.mjs), on the session bus:
//  - org.freedesktop.Notifications: records each Notify call as a JSON line in $LOG;
//    writing "click <id>" to $CTRL emits ActionInvoked(id, "default") (a click on the notification).
//  - org.kde.StatusNotifierWatcher: lets apps register a tray icon; "menu" in $CTRL writes the tray menu
//    labels to $LOG, and "menuclick <label>" clicks a tray menu item.
// Needs dbus-next, which is not a dependency of Wren: `npm i --no-save dbus-next@0.10.2` first.
import dbus from 'dbus-next'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

const { Interface } = dbus.interface
const LOG = process.env.LOG ?? '/tmp/notifyd.log'
const CTRL = process.env.CTRL ?? '/tmp/notifyd.ctrl'
const log = (o) => appendFileSync(LOG, JSON.stringify(o) + '\n')
writeFileSync(LOG, '')
writeFileSync(CTRL, '')

const bus = dbus.sessionBus()
let nextId = 1

class Notifications extends Interface {
  GetCapabilities() {
    return ['body', 'actions']
  }
  Notify(app, replaces, icon, summary, body, actions, hints, timeout) {
    const id = nextId++
    log({ kind: 'notify', id, app, summary, body, actions })
    return id
  }
  CloseNotification(id) {
    log({ kind: 'close', id })
  }
  GetServerInformation() {
    return ['fake-notifyd', 'wren-test', '1.0', '1.2']
  }
  ActionInvoked(id, key) {
    return [id, key]
  }
  NotificationClosed(id, reason) {
    return [id, reason]
  }
}
Notifications.configureMembers({
  methods: {
    GetCapabilities: { inSignature: '', outSignature: 'as' },
    Notify: { inSignature: 'susssasa{sv}i', outSignature: 'u' },
    CloseNotification: { inSignature: 'u', outSignature: '' },
    GetServerInformation: { inSignature: '', outSignature: 'ssss' }
  },
  signals: { ActionInvoked: { signature: 'us' }, NotificationClosed: { signature: 'uu' } }
})

let tray = null
class Watcher extends Interface {
  RegisterStatusNotifierItem(service) {
    log({ kind: 'tray', service })
  }
  RegisterStatusNotifierHost() {}
}
Watcher.configureMembers({
  methods: {
    RegisterStatusNotifierItem: { inSignature: 's', outSignature: '' },
    RegisterStatusNotifierHost: { inSignature: 's', outSignature: '' }
  },
  properties: {
    RegisteredStatusNotifierItems: { signature: 'as', access: 'read' },
    IsStatusNotifierHostRegistered: { signature: 'b', access: 'read' },
    ProtocolVersion: { signature: 'i', access: 'read' }
  }
})
Object.defineProperty(Watcher.prototype, 'RegisteredStatusNotifierItems', { get: () => (tray ? [tray.service] : []) })
Object.defineProperty(Watcher.prototype, 'IsStatusNotifierHostRegistered', { get: () => true })
Object.defineProperty(Watcher.prototype, 'ProtocolVersion', { get: () => 0 })

const notifications = new Notifications('org.freedesktop.Notifications')
bus.export('/org/freedesktop/Notifications', notifications)
await bus.requestName('org.freedesktop.Notifications')
const watcher = new Watcher('org.kde.StatusNotifierWatcher')
bus.export('/StatusNotifierWatcher', watcher)
await bus.requestName('org.kde.StatusNotifierWatcher')

// Remember who called RegisterStatusNotifierItem (dbus-next hides the sender, so read it off the message).
bus.on('message', (msg) => {
  if (msg.member === 'RegisterStatusNotifierItem') tray = { service: msg.body[0], sender: msg.sender }
})

// Chromium's tray objects don't describe themselves (empty introspection), so call them directly.
async function trayMenu() {
  if (!tray) return null
  const name = tray.service.startsWith('/') ? tray.sender : tray.service
  const path = tray.service.startsWith('/') ? tray.service : '/StatusNotifierItem'
  const call = (p, iface, member, signature, body) =>
    bus.call(new dbus.Message({ destination: name, path: p, interface: iface, member, signature, body }))
  const menuPath = (await call(path, 'org.freedesktop.DBus.Properties', 'Get', 'ss', ['org.kde.StatusNotifierItem', 'Menu'])).body[0].value
  const layout = (await call(menuPath, 'com.canonical.dbusmenu', 'GetLayout', 'iias', [0, -1, []])).body[1]
  const items = []
  const walk = (node) => {
    const [id, p, children] = node
    if (p.label) items.push({ id, label: p.label.value, enabled: p.enabled ? p.enabled.value : true })
    for (const c of children) walk(c.value)
  }
  walk(layout)
  const menu = { Event: (id, ev, data, ts) => call(menuPath, 'com.canonical.dbusmenu', 'Event', 'isvu', [id, ev, data, ts]) }
  return { menu, items }
}

let seen = 0
setInterval(async () => {
  if (!existsSync(CTRL)) return
  const lines = readFileSync(CTRL, 'utf8').split('\n').filter(Boolean)
  for (const line of lines.slice(seen)) {
    seen++
    const [cmd, ...rest] = line.split(' ')
    try {
      if (cmd === 'click') {
        notifications.ActionInvoked(Number(rest[0]), 'default')
        log({ kind: 'clicked', id: Number(rest[0]) })
      } else if (cmd === 'menu') {
        const m = await trayMenu()
        log({ kind: 'menu', items: m?.items ?? null })
      } else if (cmd === 'menuclick') {
        const m = await trayMenu()
        const it = m?.items.find((x) => x.label.replace(/_/g, '') === rest.join(' '))
        if (it) await m.menu.Event(it.id, 'clicked', new dbus.Variant('s', ''), 0)
        log({ kind: 'menuclicked', label: rest.join(' '), ok: !!it })
      }
    } catch (e) {
      log({ kind: 'error', cmd, error: String(e?.message ?? e) })
    }
  }
}, 150)
log({ kind: 'ready' })

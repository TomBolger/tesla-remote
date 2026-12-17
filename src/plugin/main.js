// Tesla Remote - Pebble plugin (Pebble app 2.0+). Lets assistants such as Billy read the car's status
// and send it commands ("lock my car", "warm up the car to 70"), using this app's own setup: the
// plugin shares localStorage with the app's phone code, so the same Tesla sign-in, car key and car
// sessions are used and nothing is copied anywhere else. tools/build_plugin.py bundles this file with
// ../pkjs/tesla.js, crypto.js and proto.js into src/plugin/index.js (the file the Pebble app runs).
var T = require('./tesla.js');
var C = require('./crypto.js');

var SOURCE = 'vehicle/tesla';

function configured() {
  var c = T.cfg(), t = T.tokens();
  return !!(c.clientId && c.vin && (t.refresh || t.access));
}

function fToC(f) { return Math.round((f - 32) * 5 / 9 * 2) / 2; }
function cToF(c) { return Math.round(c * 9 / 5 + 32); }

function useFahrenheit(d) {
  var c = T.cfg(), g = (d && d.gui_settings) || {};
  return c.tempUnit ? c.tempUnit === 'F' : g.gui_temperature_units === 'F';
}
function useMiles(d) {
  var c = T.cfg(), g = (d && d.gui_settings) || {};
  return c.distUnit ? c.distUnit === 'mi' : (g.gui_distance_units ? /mi/.test(g.gui_distance_units) : true);
}

// Car errors -> plugin errors the caller can explain
function pluginError(e) {
  e = e || {};
  // Not one of the car's own errors (those have code and text): a crash here, so say exactly what it was
  if (!e.code && !e.text) return ['UNKNOWN', 'Tesla Remote\'s plugin failed: ' + (e.message || String(e)) + (e.stack ? ' @ ' + String(e.stack).split('\n').slice(0, 2).join(' | ') : '')];
  var text = (e.text || 'Car error') + (e.extra && typeof e.extra !== 'number' ? ' (' + e.extra + ')' : '');
  if (e.code === 'setup' || e.code === 'novehicle') return ['AUTH_REQUIRED', 'Tesla Remote isn\'t signed in to your Tesla on this phone (' + text + '): open Tesla Remote\'s settings in the Pebble app.'];
  if (e.code === 'fault' && (e.extra === 3 || e.extra === 4)) return ['AUTH_REQUIRED', 'The car doesn\'t know this phone\'s key yet: pair it in Tesla Remote\'s settings.'];
  if (e.code === 'perm') return ['AUTH_REQUIRED', 'Tesla says this sign-in isn\'t allowed to do that (' + text + '). In Tesla Remote\'s settings, sign in to Tesla again and leave every permission ticked, especially Vehicle Commands and Vehicle Charging Management.'];
  if (e.code === 'net') return ['UNKNOWN', 'No connection to Tesla (' + text + ').'];
  if (e.code === 'wake') return ['TIMEOUT', 'The car didn\'t wake up. Try again in a minute.'];
  if (e.code === 'engine') return ['UNKNOWN', 'This phone app is too old to sign car commands.'];
  return ['UNKNOWN', text];
}

function run(name, value) {
  return new Promise(function (resolve, reject) {
    if (!configured()) return reject({ code: 'setup', text: 'Not set up' });
    if (!T.COMMANDS[name]) return reject({ code: 'http', text: 'Unknown command ' + name });
    T.command(name, value, function () {}, function (e) { if (e) reject(e); else resolve(); });
  });
}

function fresh() {
  return new Promise(function (resolve, reject) {
    if (!configured()) return reject({ code: 'setup', text: 'Not set up' });
    T.vehicleState(function (e, st) {
      if (e) return reject(e);
      var last = T.getJSON('tr_last') || { at: 0, d: {} };
      if (st !== 'online') return resolve({ d: last.d || {}, at: last.at || 0, state: st });
      T.vehicleData(function (e2, d) {
        if (e2) return resolve({ d: last.d || {}, at: last.at || 0, state: st });
        resolve({ d: d, at: Date.now(), state: 'online' });
      });
    });
  });
}

// --- the car's status (source vehicle/tesla) ------------------------------------------------------
function num(v, unit) { return typeof v === 'number' ? { numericValue: { value: Math.round(v * 10) / 10, unit: unit } } : null; }
function text(t) { return { shortText: { text: String(t) } }; }
function yes(b, on, off) { return { boolean: { value: !!b }, shortText: { text: b ? on : off } }; }

function statusProperties(r) {
  var d = r.d || {}, ch = d.charge_state || {}, cl = d.climate_state || {}, vs = d.vehicle_state || {};
  var f = useFahrenheit(d), mi = useMiles(d), live = r.state === 'online';
  function temp(c) { return typeof c === 'number' ? { numericValue: { value: f ? cToF(c) : Math.round(c * 2) / 2, unit: f ? '°F' : '°C' } } : null; }
  var p = {
    name: text(T.cfg().carName || vs.vehicle_name || 'Tesla'),
    state: text(r.state === 'online' ? 'awake' : (r.state || 'unknown')),
    battery: num(ch.battery_level, '%'),
    range: typeof ch.battery_range === 'number' ? num(mi ? ch.battery_range : ch.battery_range * 1.609344, mi ? 'mi' : 'km') : null,
    charging: ch.charging_state ? text(ch.charging_state + (ch.charging_state === 'Charging' && ch.minutes_to_full_charge ? ', ' + ch.minutes_to_full_charge + ' min to limit' : '')) : null,
    charge_limit: num(ch.charge_limit_soc, '%'),
    locked: typeof vs.locked === 'boolean' ? yes(vs.locked, 'Locked', 'Unlocked') : null,
    climate: yes(live && cl.is_climate_on, 'On', 'Off'),
    inside_temp: temp(cl.inside_temp),
    outside_temp: temp(cl.outside_temp),
    set_temp: temp(cl.driver_temp_setting),
    sentry: typeof vs.sentry_mode === 'boolean' ? yes(vs.sentry_mode, 'On', 'Off') : null,
    doors_open: text([['driver', vs.df], ['passenger', vs.pf], ['rear left', vs.dr], ['rear right', vs.pr], ['frunk', vs.ft], ['trunk', vs.rt]]
      .filter(function (x) { return x[1]; }).map(function (x) { return x[0]; }).join(', ') || 'none'),
    windows: text((vs.fd_window || vs.fp_window || vs.rd_window || vs.rp_window) ? 'Open' : 'Closed'),
    updated: r.at ? { timestamp: { value: Math.round(r.at / 1000) } } : null
  };
  Object.keys(p).forEach(function (k) { if (!p[k]) delete p[k]; });
  return p;
}

Pebble.registerSourceHandler(function (request, respond) {
  if (request.category + '/' + request.item !== SOURCE) return respond.error('PLUGIN_UNAVAILABLE', 'unknown item ' + request.item);
  fresh().then(function (r) {
    respond.data({ validUntilMs: Date.now() + 60000, instances: [{ instanceId: T.cfg().vin || 'car', properties: statusProperties(r) }] });
  }, function (e) {
    var pe = pluginError(e);
    respond.error(pe[0], pe[1]);
  });
});

// --- commands ------------------------------------------------------------------------------------
var SEATS = { driver: 0, passenger: 1, rear_left: 2, rear_center: 3, rear_right: 4, third_row_left: 5, third_row_right: 6 };

function celsius(args) {
  var t = Number(args.temperature);
  if (!isFinite(t)) return null;
  var unit = String(args.unit || '').toUpperCase();
  var f = unit ? unit === 'F' : (t > 40 || useFahrenheit((T.getJSON('tr_last') || {}).d));
  var c = f ? fToC(t) : t;
  return Math.max(15, Math.min(28, c));
}

// Each action: [command name, value, what to say]
function plan(action, args) {
  switch (action) {
    case 'lock': return [['lock'], 'Locked.'];
    case 'unlock': return [['unlock'], 'Unlocked.'];
    case 'climate': {
      if (args.on === false) return [['climate_off'], 'Climate off.'];
      var c = celsius(args);
      var steps = [['climate_on']];
      if (c !== null) steps.push(['set_temp', c]);
      return [steps, 'Climate on' + (c !== null ? ', set to ' + args.temperature + '°' + (String(args.unit || '').toUpperCase() || '') : '') + '.'];
    }
    case 'set_temperature': {
      var c2 = celsius(args);
      if (c2 === null) return null;
      return [['set_temp', c2], 'Set to ' + args.temperature + '°.'];
    }
    case 'defrost': return [[args.on === false ? 'defrost_off' : 'defrost_on'], args.on === false ? 'Defrost off.' : 'Defrosting.'];
    case 'seat_heater': {
      var pos = SEATS[args.seat] === undefined ? 0 : SEATS[args.seat];
      var lv = Math.max(0, Math.min(3, parseInt(args.level, 10) || 0));
      return [['seat', pos * 16 + lv], 'Seat heater ' + (lv ? 'set to ' + lv : 'off') + '.'];
    }
    case 'steering_wheel_heater': return [[args.on === false ? 'wheel_off' : 'wheel_on'], 'Steering wheel heater ' + (args.on === false ? 'off.' : 'on.')];
    case 'open_frunk': return [['frunk'], 'Frunk opened.'];
    case 'open_trunk': return [['trunk'], 'Trunk opened.'];
    case 'close_trunk': return [['trunk_close'], 'Closing the trunk.'];
    case 'charging': return [[args.start === false ? 'charge_stop' : 'charge_start'], args.start === false ? 'Charging stopped.' : 'Charging started.'];
    case 'set_charge_limit': {
      var p = Math.max(50, Math.min(100, parseInt(args.percent, 10) || 80));
      return [['charge_limit', p], 'Charge limit set to ' + p + '%.'];
    }
    case 'charge_port': return [[args.open === false ? 'port_close' : 'port_open'], args.open === false ? 'Charge port closing.' : 'Charge port opened.'];
    case 'sentry_mode': return [['sentry', args.on === false ? 0 : 1], 'Sentry Mode ' + (args.on === false ? 'off.' : 'on.')];
    case 'windows': return [[args.action === 'close' ? 'close_windows' : 'vent'], args.action === 'close' ? 'Closing the windows.' : 'Windows vented.'];
    case 'honk': return [['honk'], 'Honked.'];
    case 'flash_lights': return [['flash'], 'Flashed the lights.'];
    default: return null;
  }
}

Pebble.registerActionHandler(function (request, respond) {
  var args = request.args || {};
  var p = plan(request.action, args);
  if (!p) return respond.error('INVALID_ARGS', 'Unknown action or missing value: ' + request.action);
  var steps = Array.isArray(p[0][0]) ? p[0] : [p[0]];
  var chain = Promise.resolve();
  steps.forEach(function (s) { chain = chain.then(function () { return run(s[0], s[1]); }); });
  chain.then(function () {
    try { Pebble.refreshSources([SOURCE]); } catch (e) { /* nobody is watching */ }
    respond.ok({ text: p[1], refreshed: [SOURCE] });
  }, function (e) {
    var pe = pluginError(e);
    respond.error(pe[0], pe[1]);
  });
});

// For tests
if (typeof module !== 'undefined') module.exports = { plan: plan, statusProperties: statusProperties, pluginError: pluginError, celsius: celsius, _C: C };

// Pebble plugin (src/plugin): every action in package.json is handled, temperatures convert, status reads,
// errors are ones a caller can explain, and the bundle (src/plugin/index.js) is up to date.
var assert = require('assert'), cp = require('child_process'), path = require('path');
var store = {};
global.localStorage = { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = String(v); }, removeItem: function (k) { delete store[k]; } };
var handlers = {};
global.Pebble = { registerSourceHandler: function (f) { handlers.source = f; }, registerActionHandler: function (f) { handlers.action = f; }, refreshSources: function () {} };

cp.execFileSync('python3', [path.join(__dirname, '..', 'tools', 'build_plugin.py'), '--check'], { stdio: 'inherit' });
var plugin = require('../src/plugin/index.js');   // the bundle: registers its handlers like the Pebble app expects
assert.ok(handlers.source && handlers.action, 'bundle registers source and action handlers');

var manifest = require('../package.json').pebble.plugin;
manifest.actions.forEach(function (a) {
  var args = {};
  (a.parameters.required || []).forEach(function (k) {
    var t = a.parameters.properties[k];
    args[k] = t.enum ? t.enum[0] : (t.type === 'boolean' ? true : 70);
  });
  assert.ok(plugin.plan(a.name, args), 'handled: ' + a.name);
});

// temperatures: explicit units, and a bare 70 means Fahrenheit
assert.strictEqual(plugin.celsius({ temperature: 70, unit: 'F' }), 21);
assert.strictEqual(plugin.celsius({ temperature: 22, unit: 'C' }), 22);
assert.strictEqual(plugin.celsius({ temperature: 72 }), 22);
assert.strictEqual(plugin.celsius({ temperature: 99, unit: 'F' }), 28);   // the car's maximum
var climate = plugin.plan('climate', { on: true, temperature: 70, unit: 'F' });
assert.deepStrictEqual(climate[0], [['climate_on'], ['set_temp', 21]]);
assert.deepStrictEqual(plugin.plan('seat_heater', { seat: 'passenger', level: 2 })[0], ['seat', 18]);
assert.deepStrictEqual(plugin.plan('climate', { on: false })[0], ['climate_off']);

// status
localStorage.setItem('tr_config', JSON.stringify({ tempUnit: 'F', distUnit: 'mi', carName: 'Blue' }));
var props = plugin.statusProperties({ state: 'online', at: 1790000000000, d: {
  charge_state: { battery_level: 76, battery_range: 231.4, charging_state: 'Charging', minutes_to_full_charge: 40, charge_limit_soc: 80 },
  climate_state: { is_climate_on: true, inside_temp: 21, outside_temp: 4, driver_temp_setting: 21 },
  vehicle_state: { locked: true, sentry_mode: false, ft: 0, rt: 1 } } });
assert.strictEqual(props.name.shortText.text, 'Blue');
assert.strictEqual(props.battery.numericValue.value, 76);
assert.strictEqual(props.range.numericValue.unit, 'mi');
assert.strictEqual(props.locked.boolean.value, true);
assert.strictEqual(props.inside_temp.numericValue.value, 70);
assert.strictEqual(props.doors_open.shortText.text, 'trunk');
assert.ok(/40 min/.test(props.charging.shortText.text));

// not set up: callers are told to sign in, not given a crash
var got = null;
handlers.action({ action: 'lock', args: {} }, { ok: function () { got = 'ok'; }, error: function (c, m) { got = [c, m]; } });
setTimeout(function () {
  assert.strictEqual(got[0], 'AUTH_REQUIRED');
  assert.ok(/settings/.test(got[1]));
  assert.deepStrictEqual(plugin.pluginError({ code: 'fault', extra: 3 })[0], 'AUTH_REQUIRED');
  console.log('plugin_test: all good');
}, 20);

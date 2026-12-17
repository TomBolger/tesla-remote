// Runs the plugin bundle the way the Pebble app does: only fetch, WebSocket, location, storage and console;
// touching XMLHttpRequest, setTimeout, crypto (and the rest) throws, like on the phone.
var assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
var code = fs.readFileSync(path.join(__dirname, '..', 'src', 'plugin', 'index.js'), 'utf8');

function sandbox(routes, noBlockingWait) {
  var store = {
    tr_config: JSON.stringify({ clientId: 'c', vin: 'VIN1', relay: 'https://relay.example.workers.dev', tempUnit: 'F', distUnit: 'mi', privHex: '00000000000000000000000000000000000000000000000000000000000000a1', pubHex: '04' + Array(129).join('1') }),
    tr_tokens: JSON.stringify({ access: 'tok', refresh: 'r', expiresAt: Date.now() + 3600e3 })
  };
  var calls = [], handlers = {};
  var ctx = {
    console: { log: function () {} },
    localStorage: { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = String(v); }, removeItem: function (k) { delete store[k]; } },
    Pebble: { registerSourceHandler: function (f) { handlers.source = f; }, registerActionHandler: function (f) { handlers.action = f; }, refreshSources: function () {} },
    fetch: function (url, opts) {
      calls.push((opts.method || 'GET') + ' ' + url);
      for (var i = 0; i < routes.length; i++) {
        if (routes[i][0].test(url)) {
          var r = routes[i][1](url, opts);
          return Promise.resolve({ status: r[0], text: function () { return Promise.resolve(JSON.stringify(r[1])); } });
        }
      }
      return Promise.resolve({ status: 404, text: function () { return Promise.resolve('{}'); } });
    }
  };
  ['XMLHttpRequest', 'setTimeout', 'setInterval', 'clearTimeout', 'crypto', 'document', 'window'].forEach(function (name) {
    Object.defineProperty(ctx, name, { get: function () { throw new Error(name + ' is not available to plugins'); } });
  });
  vm.createContext(ctx);
  if (noBlockingWait) vm.runInContext('Atomics = undefined; SharedArrayBuffer = undefined;', ctx);
  vm.runInContext(code, ctx);
  return { handlers: handlers, calls: calls };
}

function respond(done) {
  return { data: function (d) { done(null, d); }, ok: function (d) { done(null, d); }, error: function (c, m) { done({ code: c, message: m }); } };
}

// 1. Reading the car (asleep): status from the last saved data, no crash
var s1 = sandbox([[/\/api\/1\/vehicles\/VIN1$/, function () { return [200, { response: { state: 'asleep' } }]; }]]);
s1.handlers.source({ category: 'vehicle', item: 'tesla' }, respond(function (e, d) {
  assert.ifError(e && new Error(e.message));
  assert.strictEqual(d.instances[0].properties.state.shortText.text, 'asleep');

  // 2. A command to a sleeping car: wakes it, waiting through the relay (no timers here)
  var state = 'asleep', polls = 0;
  var s2 = sandbox([
    [/wake_up$/, function () { return [200, { response: { state: 'asleep' } }]; }],
    [/\/wait\/\d+$/, function () { return [200, { waited: 0 }]; }],
    [/\/api\/1\/vehicles\/VIN1$/, function () { polls++; if (polls >= 2) state = 'online'; return [200, { response: { state: state } }]; }],
    [/signed_command$/, function () { return state === 'online' ? [500, { error: 'test stops here' }] : [408, { error: 'vehicle unavailable: vehicle is offline or asleep' }]; }]
  ], true);
  s2.handlers.action({ action: 'flash_lights', args: {} }, respond(function (e2) {
    if (process.env.DEBUG) console.log(s2.calls, e2);
    var waits = s2.calls.filter(function (c) { return /\/wait\//.test(c); }).length;
    assert.ok(s2.calls.some(function (c) { return /wake_up$/.test(c); }), 'woke the car');
    assert.ok(waits > 0, 'waited through the relay');
    assert.ok(!e2 || !/not available to plugins/.test(e2.message), 'no plugin-environment crash: ' + (e2 && e2.message));
    console.log('plugin_sandbox_test: all good (' + waits + ' relay waits, then: ' + (e2 ? e2.message : 'ok') + ')');
  }));
}));

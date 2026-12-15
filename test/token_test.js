// Token refresh: one request at a time, fallback to the previous token, and honest errors.
var store = {};
global.localStorage = { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = String(v); }, removeItem: function (k) { delete store[k]; } };
var calls = [], replies = [];
global.XMLHttpRequest = function () {};
XMLHttpRequest.prototype.open = function (m, u) { this.u = u; };
XMLHttpRequest.prototype.setRequestHeader = function () {};
XMLHttpRequest.prototype.send = function (body) {
  var x = this; calls.push(body); var r = replies.shift() || [500, '{}'];
  setTimeout(function () { x.readyState = 4; x.status = r[0]; x.responseText = r[1]; x.onreadystatechange(); }, 20);
};
var T = require('../src/pkjs/tesla.js');
function ok(c, m) { console.log((c ? 'PASS ' : 'FAIL ') + m); }
T.saveCfg({ clientId: 'id' });
T.setJSON('tr_tokens', { refresh: 'R0' });
replies.push([200, JSON.stringify({ access_token: 'A1', refresh_token: 'R1', expires_in: 28800 })]);
var done = 0;
T.refresh(function (e) { done++; }); T.refresh(function (e) { done++; }); T.refresh(function (e) { done++; });
setTimeout(function () {
  ok(calls.length === 1 && done === 3 && T.tokens().refresh === 'R1' && T.tokens().prevRefresh === 'R0', 'three refreshes at once make one request and keep the old token as a fallback');
  calls = [];
  replies.push([401, JSON.stringify({ error: 'invalid_grant', error_description: 'refresh token is invalid' })]);
  replies.push([200, JSON.stringify({ access_token: 'A2', refresh_token: 'R2' })]);
  T.refresh(function (e) {
    ok(!e && calls.length === 2 && /R0/.test(calls[1]) && T.tokens().refresh === 'R2', 'rejected token recovers with the previous one');
    calls = [];
    replies.push([503, 'busy']);
    T.refresh(function (e2) {
      ok(e2 && e2.code === 'server' && !T.cfg().authError, 'Tesla being busy is not "sign in again"');
      replies.push([401, JSON.stringify({ error: 'invalid_grant' })]);
      replies.push([401, JSON.stringify({ error: 'invalid_grant' })]);
      T.refresh(function (e3) {
        ok(e3 && e3.code === 'setup' && T.cfg().authError, 'a truly ended sign-in says sign in again, and settings is told');
      });
    });
  });
}, 200);

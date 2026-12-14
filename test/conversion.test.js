import test from 'node:test';
import assert from 'node:assert/strict';

import { detect } from '../src/core/detect.js';
import parseLinks from '../src/core/parsers/links.js';
import serializeLinks, { toBase64Sub } from '../src/core/serializers/links.js';
import parseMihomo from '../src/core/parsers/mihomo.js';
import serializeMihomo from '../src/core/serializers/mihomo.js';
import parseSingbox from '../src/core/parsers/singbox.js';
import serializeSingbox from '../src/core/serializers/singbox.js';
import { splitMultiLink } from '../src/core/split-links.js';
import { normalizePort, normalizeType } from '../src/core/model.js';

test('normalizes only supported node types', () => {
  assert.equal(normalizeType('VLESS'), 'vless');
  assert.equal(normalizeType('ss'), 'shadowsocks');
  assert.equal(normalizeType('unknown-protocol'), '');
  assert.equal(normalizeType(''), '');
});

test('normalizes server ports to integers across parsers', () => {
  assert.equal(normalizePort('443'), 443);
  assert.equal(normalizePort(8443), 8443);
  assert.equal(normalizePort('not-a-port'), undefined);
  assert.equal(normalizePort(65536), undefined);

  const vmessPayload = Buffer.from(JSON.stringify({
    v: '2',
    ps: 'vmess',
    add: 'example.com',
    port: '9443',
    id: 'uuid'
  })).toString('base64');
  const [vmess] = parseLinks(`vmess://${vmessPayload}`);
  assert.equal(vmess.server_port, 9443);
  assert.equal(typeof vmess.server_port, 'number');

  const [mihomo] = parseMihomo([
    'proxies:',
    '  - name: ss',
    '    type: ss',
    '    server: example.com',
    '    port: "8388"',
    '    cipher: aes-256-gcm',
    '    password: pass'
  ].join('\n'));
  assert.equal(mihomo.server_port, 8388);
  assert.equal(typeof mihomo.server_port, 'number');

  const [singbox] = parseSingbox(JSON.stringify([{
    type: 'vless',
    server: 'example.com',
    server_port: '8443',
    uuid: 'uuid'
  }]));
  assert.equal(singbox.server_port, 8443);
  assert.equal(typeof singbox.server_port, 'number');

  const rawNode = {
    tag: 'port',
    type: 'vless',
    server: 'example.com',
    server_port: '9443',
    uuid: 'uuid'
  };
  assert.equal(JSON.parse(serializeSingbox([rawNode]))[0].server_port, 9443);
  assert.match(serializeMihomo([rawNode]), /port: 9443/);
  assert.match(serializeLinks([rawNode]), /example\.com:9443/);
});

test('skips malformed VMess payloads without aborting other links', () => {
  const validLink = 'trojan://secret@example.com:443#valid';
  const nodes = parseLinks(`vmess://not-valid-json\n${validLink}`);

  assert.deepEqual(nodes.map((node) => node.type), ['trojan']);
  assert.equal(nodes[0].tag, 'valid');
});

test('preserves VLESS Reality and WebSocket parameters through share links', () => {
  const source = 'vless://uuid@example.com:443?security=reality&pbk=pubkey&sid=abcd&type=ws&host=edge.example.com&path=%2Fws#edge';
  const [node] = parseLinks(source);

  assert.equal(node.type, 'vless');
  assert.equal(node.transport.type, 'ws');
  assert.equal(node.tls.reality.public_key, 'pubkey');

  const [roundTripped] = parseLinks(serializeLinks([node]));
  assert.deepEqual(roundTripped.transport, node.transport);
  assert.deepEqual(roundTripped.tls, node.tls);
});

// 以下分享链接及预期认证值为同格式随机样例，IP 属于文档保留网段；不可用于实际连接。
const providedShareLinkCases = [
  {
    name: 'Shadowsocks SIP002 escaped userinfo',
    source: 'ss://2022-blake3-aes-128-gcm%3AGiApJ4%2BzoiwyBueGBjvepw%3D%3D@192.0.2.184:36641#ss-WACUS',
    expected: {
      tag: 'ss-WACUS',
      type: 'shadowsocks',
      server: '192.0.2.184',
      server_port: 36641,
      method: '2022-blake3-aes-128-gcm',
      password: 'GiApJ4+zoiwyBueGBjvepw=='
    }
  },
  {
    name: 'Shadowsocks base64 userinfo',
    source: 'ss://MjAyMi1ibGFrZTMtYWVzLTEyOC1nY206R2lBcEo0K3pvaXd5QnVlR0JqdmVwdz09@192.0.2.184:36641#ss-WACUS',
    expected: {
      tag: 'ss-WACUS',
      type: 'shadowsocks',
      server: '192.0.2.184',
      server_port: 36641,
      method: '2022-blake3-aes-128-gcm',
      password: 'GiApJ4+zoiwyBueGBjvepw=='
    }
  },
  {
    name: 'Hysteria2 TLS params',
    source: 'hy2://W5Vuxmj%2F%2FuDtTBQ8VuhPAR%3D%3D@192.0.2.184:17539/?sni=www.bing.com&alpn=h3&insecure=1#hy2-WACUS',
    expected: {
      tag: 'hy2-WACUS',
      type: 'hysteria2',
      server: '192.0.2.184',
      server_port: 17539,
      password: 'W5Vuxmj//uDtTBQ8VuhPAR==',
      tls: {
        enabled: true,
        server_name: 'www.bing.com',
        insecure: true
      }
    }
  },
  {
    name: 'TUIC TLS params',
    source: 'tuic://b466c906-bced-5ece-f92f-3b7f7489dc5b:pHzcOTeSw4RIJ19lyIfAYv%3D%3D@192.0.2.184:55287/?congestion_control=bbr&alpn=h3&sni=www.bing.com&insecure=1#tuic-WACUS',
    expected: {
      tag: 'tuic-WACUS',
      type: 'tuic',
      server: '192.0.2.184',
      server_port: 55287,
      uuid: 'b466c906-bced-5ece-f92f-3b7f7489dc5b',
      password: 'pHzcOTeSw4RIJ19lyIfAYv==',
      tls: {
        enabled: true,
        server_name: 'www.bing.com',
        insecure: true,
        alpn: ['h3']
      },
      congestion_control: 'bbr'
    }
  },
  {
    name: 'VLESS Reality',
    source: 'vless://74bfb836-1d1b-383b-a549-e8dba9c878a4@192.0.2.184:51604?encryption=none&flow=xtls-rprx-vision&security=reality&sni=addons.mozilla.org&fp=chrome&pbk=6KtCJ_VDur0vB-J7ICgxbEF_mivdhiawvT5wSI3azXQ&sid=fff78afd8a316937#reality-WACUS',
    expected: {
      tag: 'reality-WACUS',
      type: 'vless',
      server: '192.0.2.184',
      server_port: 51604,
      uuid: '74bfb836-1d1b-383b-a549-e8dba9c878a4',
      tls: {
        enabled: true,
        server_name: 'addons.mozilla.org',
        insecure: false,
        reality: {
          enabled: true,
          public_key: '6KtCJ_VDur0vB-J7ICgxbEF_mivdhiawvT5wSI3azXQ',
          short_id: 'fff78afd8a316937'
        },
        utls: {
          enabled: true,
          fingerprint: 'chrome'
        }
      },
      flow: 'xtls-rprx-vision'
    }
  },
  {
    name: 'AnyTLS Reality',
    source: 'anytls://4U7Q0yE2XgIR8jFk7x07BR%3D%3D@192.0.2.184:56000/?security=reality&sni=addons.mozilla.org&fp=chrome&pbk=6KtCJ_VDur0vB-J7ICgxbEF_mivdhiawvT5wSI3azXQ&sid=fff78afd8a316937#anytls-WACUS',
    expected: {
      tag: 'anytls-WACUS',
      type: 'anytls',
      server: '192.0.2.184',
      server_port: 56000,
      password: '4U7Q0yE2XgIR8jFk7x07BR==',
      tls: {
        enabled: true,
        server_name: 'addons.mozilla.org',
        insecure: false,
        reality: {
          enabled: true,
          public_key: '6KtCJ_VDur0vB-J7ICgxbEF_mivdhiawvT5wSI3azXQ',
          short_id: 'fff78afd8a316937'
        },
        utls: {
          enabled: true,
          fingerprint: 'chrome'
        }
      }
    }
  }
];

for (const { name, source, expected } of providedShareLinkCases) {
  test(`converts ${name} share links to bare sing-box outbound arrays and back`, () => {
    const expectedArray = [expected];
    const nodes = parseLinks(source);
    assert.deepEqual(JSON.parse(serializeSingbox(nodes)), expectedArray);

    const reparsed = parseLinks(serializeLinks(parseSingbox(JSON.stringify(expectedArray))));
    assert.deepEqual(JSON.parse(serializeSingbox(reparsed)), expectedArray);
  });
}

test('parses base64 subscriptions generated from multiple share links', () => {
  const nodes = parseLinks([
    'ss://YWVzLTI1Ni1nY206dW5kZWZpbmVk@example.com:8388#ss',
    'trojan://secret@example.com:443?security=tls&sni=example.com#trojan'
  ].join('\n'));

  const subscription = toBase64Sub(nodes);
  const parsed = parseLinks(subscription, { subscription: true });

  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed.map((node) => node.type), ['shadowsocks', 'trojan']);
});

test('keeps IPv6 hosts bracketed only at share-link boundaries', () => {
  const [node] = parseLinks('ss://YWVzLTI1Ni1nY206dW5kZWZpbmVk@[2001:db8::1]:8388#ipv6');

  assert.equal(node.server, '2001:db8::1');
  assert.match(serializeLinks([node]), /@\[2001:db8::1\]:8388/);
});

test('accepts wireguard and socks4 URI aliases consistently across detect split and parse', () => {
  const input = [
    'wireguard://vpn.example.com:51820?pk=priv&bpk=peer&ip=192.0.2.48/32#wg',
    'socks4://user:pass@example.com:1080#legacy'
  ].join(';');

  assert.equal(detect(input), 'links');
  assert.equal(splitMultiLink(input).length, 2);

  const nodes = parseLinks(input.replace(';', '\n'));
  assert.deepEqual(nodes.map((node) => node.type), ['wireguard', 'socks']);
  assert.equal(nodes[1].version, '4');
});

test('serializes hysteria v1 auth in userinfo and keeps links parseable', () => {
  const source = [{
    tag: 'legacy',
    type: 'hysteria',
    server: 'example.com',
    server_port: 443,
    password: 'secret',
    server_name: 'example.com',
    tls: { enabled: true, server_name: 'example.com' }
  }];

  const [link] = serializeLinks(source).split('\n');
  assert.match(link, /^hysteria:\/\/secret@example\.com:443\?sni=example\.com#legacy$/);

  const [parsed] = parseLinks(link);
  assert.equal(parsed.type, 'hysteria');
  assert.equal(parsed.password, 'secret');
  assert.equal(parsed.server_name, 'example.com');
});

test('normalizes Mihomo hy1 aliases into convertible hysteria nodes', () => {
  const yaml = [
    'proxies:',
    '  - name: hy1',
    '    type: hy1',
    '    server: example.com',
    '    port: 443',
    '    password: secret',
    '    sni: example.com'
  ].join('\n');

  const [node] = parseMihomo(yaml);

  assert.equal(node.type, 'hysteria');
  assert.equal(node.password, 'secret');
  assert.equal(node.server_name, 'example.com');
});

test('serializes Hysteria obfsObj to sing-box obfs fields', () => {
  const hy2 = parseLinks('hy2://secret@example.com:443?obfs=salamander&obfs-password=mask#hy2');
  const [hy2Outbound] = JSON.parse(serializeSingbox(hy2));

  assert.deepEqual(hy2Outbound.obfs, {
    type: 'salamander',
    password: 'mask'
  });
  assert.equal('obfsObj' in hy2Outbound, false);

  const hy1 = [{
    tag: 'hy1',
    type: 'hysteria',
    server: 'example.com',
    server_port: 443,
    password: 'secret',
    obfsObj: { type: 'salamander', password: 'mask' }
  }];
  const [hy1Outbound] = JSON.parse(serializeSingbox(hy1));

  assert.equal(hy1Outbound.obfs, 'mask');
  assert.equal('obfsObj' in hy1Outbound, false);
});

test('preserves native sing-box Hysteria obfs through Mihomo and share links', () => {
  const nodes = parseSingbox(JSON.stringify([
    {
      tag: 'hy2',
      type: 'hysteria2',
      server: 'example.com',
      server_port: 443,
      password: 'secret',
      obfs: { type: 'salamander', password: 'mask' },
      tls: { enabled: true, server_name: 'example.com' }
    },
    {
      tag: 'hy1',
      type: 'hysteria',
      server: 'example.com',
      server_port: 443,
      password: 'secret',
      obfs: 'legacy-mask',
      tls: { enabled: true, server_name: 'example.com' }
    }
  ]));

  assert.deepEqual(nodes[0].obfsObj, { type: 'salamander', password: 'mask' });
  assert.deepEqual(nodes[1].obfsObj, { type: 'salamander', password: 'legacy-mask' });
  assert.equal('obfs' in nodes[0], false);
  assert.equal('obfs' in nodes[1], false);

  const links = serializeLinks(nodes).split('\n');
  assert.match(links[0], /obfs=salamander/);
  assert.match(links[0], /obfs-password=mask/);
  assert.match(links[1], /obfs=salamander/);
  assert.match(links[1], /obfs-password=legacy-mask/);

  const singboxRoundTrip = JSON.parse(serializeSingbox(parseLinks(links.join('\n'))));
  assert.deepEqual(singboxRoundTrip[0].obfs, { type: 'salamander', password: 'mask' });
  assert.equal(singboxRoundTrip[1].obfs, 'legacy-mask');

  const mihomoRoundTrip = parseMihomo(serializeMihomo(nodes));
  assert.deepEqual(mihomoRoundTrip[0].obfsObj, { type: 'salamander', password: 'mask' });
  assert.deepEqual(mihomoRoundTrip[1].obfsObj, { type: 'salamander', password: 'legacy-mask' });
});

test('does not log share-link userinfo when parsing fails', () => {
  const originalWarn = console.warn;
  const calls = [];
  console.warn = (...args) => calls.push(args);

  try {
    parseLinks('ss://SUPERSECRET%E0%A4%A@example.com:8388#bad');
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], 'ss://');
  assert.equal(calls.some((args) => args.some((value) => String(value).includes('SUPERSECRET'))), false);
});

test('keeps Hysteria and TUIC fallback TLS fields inside sing-box tls only', () => {
  const yaml = [
    'proxies:',
    '  - name: hy2',
    '    type: hy2',
    '    server: example.com',
    '    port: 443',
    '    password: secret',
    '    sni: example.com',
    '    skip-cert-verify: true',
    '    alpn:',
    '      - h3',
    '  - name: tuic',
    '    type: tuic',
    '    server: example.com',
    '    port: 443',
    '    uuid: b466c906-bced-5ece-f92f-3b7f7489dc5b',
    '    password: secret',
    '    sni: example.com',
    '    skip-cert-verify: true',
    '    disable-sni: true',
    '    alpn:',
    '      - h3'
  ].join('\n');

  const outbounds = JSON.parse(serializeSingbox(parseMihomo(yaml)));

  for (const outbound of outbounds) {
    assert.equal('server_name' in outbound, false);
    assert.equal('insecure' in outbound, false);
    assert.equal('alpn' in outbound, false);
    assert.equal('disable_sni' in outbound, false);
    assert.equal(outbound.tls.server_name, 'example.com');
    assert.equal(outbound.tls.insecure, true);
    assert.deepEqual(outbound.tls.alpn, ['h3']);
  }

  assert.equal(outbounds[1].tls.disable_sni, true);
});

test('round-trips simple Mihomo Shadowsocks nodes through normalized model', () => {
  const yaml = [
    'proxies:',
    '  - name: ss',
    '    type: ss',
    '    server: example.com',
    '    port: 8388',
    '    cipher: aes-256-gcm',
    '    password: pass'
  ].join('\n');

  const [node] = parseMihomo(yaml);
  const output = serializeMihomo([node]);

  assert.equal(node.type, 'shadowsocks');
  assert.match(output, /type: ss/);
  assert.match(output, /cipher: aes-256-gcm/);
});

test('filters unsupported sing-box outbounds without failing serialization', () => {
  const input = JSON.stringify({
    outbounds: [
      { type: 'direct', tag: 'direct' },
      { type: 'vless', tag: 'vless', server: 'example.com', server_port: 443, uuid: 'uuid' }
    ]
  });

  const nodes = parseSingbox(input);
  const output = JSON.parse(serializeSingbox(nodes));

  assert.equal(nodes.length, 1);
  assert.equal(output[0].type, 'vless');
});

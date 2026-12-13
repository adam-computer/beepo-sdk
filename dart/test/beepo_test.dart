import 'dart:convert';

import 'package:beepo/beepo.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:test/test.dart';

/// A mock API that records requests and answers from [replies] in order (last one repeats).
class Api {
  final List<http.Request> requests = [];
  final List<http.Response Function(http.Request)> replies;
  Api(this.replies);
  late final client = MockClient((req) async {
    requests.add(req);
    final i = requests.length - 1;
    return replies[i < replies.length ? i : replies.length - 1](req);
  });
  Map<String, dynamic> body(int i) => jsonDecode(requests[i].body) as Map<String, dynamic>;
}

http.Response accepted(http.Request _) => http.Response(
    jsonEncode({
      'id': 'evt_1',
      'chat_id': 'c1',
      'chat_ids': ['c1', 'c2'],
      'topic': 'signups',
      'group_id': null
    }),
    202);

Beepo client(Api api, {List<BeepoException>? errors, String? environment = 'production', String? release}) => Beepo(
      token: 'beepo_tk_test',
      httpClient: api.client,
      retryDelay: const Duration(milliseconds: 1),
      environment: environment,
      release: release,
      onError: errors?.add,
    );

void main() {
  group('validate', () {
    test('title only is valid', () => expect(validate(const BeepoEvent('New signup')), isEmpty));

    test('bad fields explain themselves', () {
      final errs = validate(BeepoEvent('x' * 121,
          event: 'bad name',
          topic: 'Bad Topic!',
          url: 'http://x',
          actions: List.generate(4, (i) => BeepoAction(id: '$i', label: 'b'))));
      expect(errs.join('\n'),
          allOf(contains('title'), contains('event'), contains('topic'), contains('url'), contains('actions')));
    });

    test('data must be JSON and ≤ 16 KB', () {
      expect(validate(BeepoEvent('x', data: {'a': DateTime(2020)})), [contains('data: values must be JSON')]);
      expect(validate(BeepoEvent('x', data: {'a': 'y' * 17000})), ['data: ≤ 16 KB as JSON']);
    });

    test('action fields', () {
      final errs = validate(const BeepoEvent('x', actions: [BeepoAction(id: '', label: '', url: 'http://a')]));
      expect(errs, hasLength(3));
    });
  });

  group('send', () {
    test('posts JSON with bearer token, idempotency key, environment and release', () async {
      final api = Api([accepted]);
      final r = await client(api, release: '1.2.0+7')
          .send(BeepoEvent('New signup', event: 'user.signup', topic: 'signups', priority: Priority.high, data: {
        'plan': 'pro'
      }, actions: [
        const BeepoAction(id: 'ban', label: 'Ban', style: ActionStyle.danger, confirm: true, payload: {'u': 1})
      ]));
      expect(r.ok, isTrue);
      expect(r.id, 'evt_1');
      expect(r.chatIds, ['c1', 'c2']);
      final req = api.requests.single;
      expect(req.url.toString(), 'https://api.beepo.dev/v1/events');
      expect(req.headers['authorization'], 'Bearer beepo_tk_test');
      expect(req.headers['idempotency-key'], matches(RegExp(r'^[0-9a-f-]{36}$')));
      expect(api.body(0), {
        'event': 'user.signup',
        'title': 'New signup',
        'priority': 'high',
        'topic': 'signups',
        'data': {'plan': 'pro'},
        'actions': [
          {
            'id': 'ban',
            'label': 'Ban',
            'payload': {'u': 1},
            'confirm': true,
            'style': 'danger'
          }
        ],
        'environment': 'production',
        'release': '1.2.0+7',
      });
    });

    test('sendTitle and a custom base URL', () async {
      final api = Api([accepted]);
      final b = Beepo(token: 't', baseUrl: 'https://example.com/', httpClient: api.client, environment: 'staging');
      await b.sendTitle('Deploy finished');
      expect(api.requests.single.url.toString(), 'https://example.com/v1/events');
      expect(api.body(0), {'title': 'Deploy finished', 'environment': 'staging'});
    });

    test('retries 5xx with the same idempotency key, then succeeds', () async {
      final api = Api([(_) => http.Response('{"error":"boom"}', 503), accepted]);
      final r = await client(api).sendTitle('x');
      expect(r.ok, isTrue);
      expect(api.requests, hasLength(2));
      expect(api.requests[0].headers['idempotency-key'], api.requests[1].headers['idempotency-key']);
    });

    test('409 (duplicate) counts as sent', () async {
      final api = Api([(_) => http.Response('{"id":"evt_1"}', 409)]);
      expect((await client(api).sendTitle('x')).ok, isTrue);
    });

    test('401 is not retried and goes to onError', () async {
      final errors = <BeepoException>[];
      final api = Api([(_) => http.Response('{"error":"invalid token"}', 401)]);
      final r = await client(api, errors: errors).sendTitle('x');
      expect(r.ok, isFalse);
      expect(r.status, 401);
      expect(r.error, contains('invalid token'));
      expect(api.requests, hasLength(1));
      expect(errors.single.status, 401);
    });

    test('field errors from the server are listed', () async {
      final api = Api([
        (_) => http.Response(
            jsonEncode({
              'error': 'invalid event',
              'errors': [
                {'field': 'title', 'message': 'too long'}
              ]
            }),
            400)
      ]);
      expect((await client(api).sendTitle('x')).error, 'invalid event: title: too long');
    });

    test('429 is retried; network errors and timeouts never throw', () async {
      final api = Api([(_) => http.Response('{}', 429), accepted]);
      expect((await client(api).sendTitle('x')).ok, isTrue);

      final down = Beepo(
          token: 't',
          retries: 1,
          retryDelay: Duration.zero,
          httpClient: MockClient((_) => throw http.ClientException('offline')));
      final r = await down.sendTitle('x');
      expect(r.ok, isFalse);
      expect(r.error, contains('network error'));

      final slow = Beepo(
          token: 't',
          retries: 0,
          timeout: const Duration(milliseconds: 20),
          httpClient: MockClient((_) => Future.delayed(const Duration(seconds: 1), () => http.Response('{}', 202))));
      expect((await slow.sendTitle('x')).error, contains('timed out'));
    });

    test('invalid events and a missing token resolve without a request', () async {
      final api = Api([accepted]);
      final errors = <BeepoException>[];
      expect((await client(api, errors: errors).send(const BeepoEvent(''))).status, 400);
      final noToken = Beepo(token: '', httpClient: api.client);
      expect((await noToken.sendTitle('x')).error, contains('missing token'));
      expect(api.requests, isEmpty);
      expect(errors, hasLength(1));
    });

    test('dry run sends nothing', () async {
      final api = Api([accepted]);
      final r = await Beepo(dryRun: true, httpClient: api.client).sendTitle('x');
      expect(r.ok, isTrue);
      expect(api.requests, isEmpty);
    });

    test('topic() presets fields; the event wins', () async {
      final api = Api([accepted]);
      final orders = client(api).topic('orders', group: 'order-1042', priority: Priority.low);
      await orders.sendTitle('Order placed');
      await orders.send(const BeepoEvent('Payment failed', priority: Priority.high));
      expect(api.body(0), containsPair('topic', 'orders'));
      expect(api.body(0), containsPair('group', 'order-1042'));
      expect(api.body(0), containsPair('priority', 'low'));
      expect(api.body(1), containsPair('priority', 'high'));
    });

    test('non-ASCII text is sent as UTF-8', () async {
      final api = Api([accepted]);
      await client(api).sendTitle('🚀 Déploiement fini');
      expect(jsonDecode(utf8.decode(api.requests.single.bodyBytes))['title'], '🚀 Déploiement fini');
    });

    test('timestamp is sent as UTC ISO 8601', () async {
      final api = Api([accepted]);
      await client(api).send(BeepoEvent('x', timestamp: DateTime.utc(2026, 12, 13, 8)));
      expect(api.body(0)['timestamp'], '2026-12-13T08:00:00.000Z');
    });
  });

  group('sendError', () {
    test('builds the error card: name, message, stack, fingerprint, defaults', () async {
      final api = Api([accepted]);
      try {
        throw StateError('user 42 not found');
      } catch (e, s) {
        final r = await client(api).sendError(e, stackTrace: s, data: {'order': 7});
        expect(r.ok, isTrue);
        expect(r.fingerprint, hasLength(16));
      }
      final b = api.body(0);
      expect(b['event'], 'error.state_error');
      expect(b['title'], 'StateError: user 42 not found');
      expect(b['priority'], 'high');
      expect(b['group'], startsWith('err-'));
      expect(b['data'], {'order': 7});
      final err = b['error'] as Map;
      expect(err['name'], 'StateError');
      expect(err['handled'], isTrue);
      expect(err['stack'], contains('beepo_test.dart'));
      expect(err['runtime'], startsWith('dart '));
    });

    test('Exception("boom") reads as Exception: boom', () async {
      final api = Api([accepted]);
      await client(api).sendError(Exception('boom'));
      expect(api.body(0)['title'], 'Exception: boom');
      expect((api.body(0)['error'] as Map)['stack'], startsWith('(captured where sendError() was called'));
    });

    test('same error, same fingerprint; different ids still group', () {
      final a = toErrorInfo(StateError('user 42 not found'), StackTrace.empty);
      final b = toErrorInfo(StateError('user 43 not found'), StackTrace.empty);
      expect(a.fingerprint, b.fingerprint);
    });

    test('fingerprint recipe matches the TypeScript SDK', () {
      // node: sha256("StateError|user ? not found|").slice(0, 16)
      expect(errorFingerprint('StateError', 'user 42 not found', null), '583a39f6d8a3d000');
    });

    test('silent in development unless dev: true', () async {
      final api = Api([accepted]);
      final b = client(api, environment: 'development');
      expect((await b.sendError(Exception('x'))).skipped, 'development');
      expect(api.requests, isEmpty);
      expect((await b.sendError(Exception('x'), dev: true)).ok, isTrue);
      expect(api.requests, hasLength(1));
    });

    test('repeats within 2 s fold into the next send', () async {
      final api = Api([accepted]);
      final b = client(api);
      await b.sendError(Exception('x'), fingerprint: 'fp');
      expect((await b.sendError(Exception('x'), fingerprint: 'fp')).skipped, 'repeat');
      expect(api.requests, hasLength(1));
    });

    test('429 is not retried', () async {
      final api = Api([(_) => http.Response('{}', 429)]);
      expect((await client(api).sendError(Exception('x'))).ok, isFalse);
      expect(api.requests, hasLength(1));
    });

    test('scrubs secrets, emails and cards by default', () async {
      final api = Api([accepted]);
      await client(api)
          .sendError(Exception('token beepo_tk_abcdefgh1234 for ann@example.com card 4242 4242 4242 4242'));
      expect(api.body(0)['title'], 'Exception: token [hidden] for [hidden] card [hidden]');
      final api2 = Api([accepted]);
      await client(api2).sendError(Exception('ann@example.com'), scrub: Scrub.keepEmails);
      expect(api2.body(0)['title'], 'Exception: ann@example.com');
    });

    test('event overrides and topic', () async {
      final api = Api([accepted]);
      await client(api).topic('checkout', group: 'g1').sendError(Exception('x'),
          event: const BeepoEvent('Charge failed for #7', url: 'https://admin.example.com/7'));
      final b = api.body(0);
      expect(b['title'], 'Charge failed for #7');
      expect(b['topic'], 'checkout');
      expect(b['group'], 'g1');
      expect(b['url'], 'https://admin.example.com/7');
    });

    test('reportUncaught sends handled: false with caught_by', () async {
      final api = Api([accepted]);
      await client(api).reportUncaught(ArgumentError('bad'), StackTrace.current, caughtBy: 'FlutterError');
      expect((api.body(0)['error'] as Map)['handled'], isFalse);
      expect(api.body(0)['data'], {'caught_by': 'FlutterError'});
    });

    test('guard() reports uncaught async errors', () async {
      final api = Api([accepted]);
      final seen = <Object>[];
      client(api).guard(() {
        Future<void>(() => throw const FormatException('bad json'));
      }, onUncaught: (e, _) => seen.add(e));
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(seen.single, isA<FormatException>());
      expect(api.body(0)['event'], 'error.format_exception');
      expect((api.body(0)['error'] as Map)['handled'], isFalse);
    });

    test('a code property is picked up', () async {
      final api = Api([accepted]);
      await client(api).sendError(_CodeError('ECONN'));
      expect((api.body(0)['error'] as Map)['code'], 'ECONN');
    });
  });

  group('scrub', () {
    test('scrubValue hides secret keys and emails', () {
      expect(
          scrubValue({
            'password': 'x',
            'email': 'a@b.co',
            'nested': {'api_key': 'y', 'ok': 'fine'}
          }),
          {
            'password': '[hidden]',
            'email': '[hidden]',
            'nested': {'api_key': '[hidden]', 'ok': 'fine'},
          });
    });
    test('passwords in URLs and home folders', () {
      expect(scrubText('postgres://u:pw@host/db at /Users/adam/app/x.dart'),
          'postgres://u:[hidden]@host/db at ~/app/x.dart');
    });
  });

  group('setChat', () {
    test('PATCHes /v1/chat; bad input resolves', () async {
      final api =
          Api([(_) => http.Response.bytes(utf8.encode('{"chat":{"id":"c1","name":"Deploys","icon":"🚀"}}'), 200)]);
      final b = client(api);
      final r = await b.setChat(name: 'Deploys', icon: '🚀');
      expect(r.ok, isTrue);
      expect(r.chatId, 'c1');
      expect(api.requests.single.method, 'PATCH');
      expect(api.body(0), {'name': 'Deploys', 'icon': '🚀'});
      expect((await b.setChat()).ok, isFalse);
      await b.setChat(clearIcon: true);
      expect(api.body(1), {'icon': null});
    });
  });

  group('signatures', () {
    const secret = 'beepo_sk_test';
    const body = '{"a":1}';
    final now = DateTime.fromMillisecondsSinceEpoch(1700000000 * 1000);
    // Computed with node's crypto: HMAC-SHA256("1700000000.{\"a\":1}")
    const v1 = '54eb51498315b70d3124d35e520de3c7fd475a4bc8bac22255ff537a8e1fa4a5';

    test('accepts a good signature, rejects tampered, stale or missing ones', () {
      expect(verifySignature(body: body, signature: 't=1700000000,v1=$v1', secret: secret, now: now), isTrue);
      expect(verifySignature(body: '{"a":2}', signature: 't=1700000000,v1=$v1', secret: secret, now: now), isFalse);
      expect(
          verifySignature(
              body: body, signature: 't=1700000000,v1=$v1', secret: secret, now: now.add(const Duration(minutes: 6))),
          isFalse);
      expect(verifySignature(body: body, signature: null, secret: secret, now: now), isFalse);
    });
  });
}

class _CodeError implements Exception {
  final String code;
  _CodeError(this.code);
  @override
  String toString() => 'connection failed';
}

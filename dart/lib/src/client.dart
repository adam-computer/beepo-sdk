import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:http/http.dart' as http;

import 'env.dart' as env;
import 'errors.dart';
import 'event.dart';
import 'validate.dart';

const defaultBaseUrl = 'https://api.beepo.dev';

const _isProduct = bool.fromEnvironment('dart.vm.product');
const _isFlutter = bool.fromEnvironment('dart.library.ui');
const _defToken = String.fromEnvironment('BEEPO_TOKEN');
const _defEnv = String.fromEnvironment('BEEPO_ENV');
const _defRelease = String.fromEnvironment('BEEPO_RELEASE');
const _defUrl = String.fromEnvironment('BEEPO_URL');

String? _nz(String s) => s.isEmpty ? null : s;
String? _cap(String? s) => s == null || s.isEmpty ? null : (s.length > 32 ? s.substring(0, 32) : s);

/// The Beepo client. Create it once and reuse it.
///
/// ```dart
/// final beepo = Beepo(token: 'beepo_tk_...');
/// beepo.send(BeepoEvent('New signup', event: 'user.signup', data: {'plan': 'pro'}));
/// ```
class Beepo {
  final String? _token;
  final String _base;

  /// Per-attempt timeout. Default 5 s.
  final Duration timeout;

  /// Retries on network errors, 429 and 5xx. Default 2.
  final int retries;

  /// First retry waits about this long, doubling each time (max 4 s). Default 250 ms.
  final Duration retryDelay;

  /// Validate and print instead of sending.
  final bool dryRun;

  /// Called on any failure. send() never throws, so log here.
  final void Function(BeepoException error)? onError;

  /// Added to every event, e.g. "production". See the constructor for the default.
  final String? environment;

  /// Added to every event, e.g. "1.4.2+31".
  final String? release;

  final http.Client _http;
  final bool _ownsHttp;
  final Map<String, ({int until, int extra})> _recent = {};
  bool _reporting = false;

  /// [token] defaults to `--dart-define=BEEPO_TOKEN=...`, then the BEEPO_TOKEN environment variable (servers).
  ///
  /// [environment] defaults to BEEPO_ENV (dart-define, then environment variable); otherwise "production"
  /// in release builds and "development" in Flutter debug/profile builds. sendError() sends nothing in
  /// "development" unless you pass `dev: true`.
  ///
  /// [release] defaults to BEEPO_RELEASE (dart-define, then environment variable).
  ///
  /// Pass [httpClient] to reuse your own (or a mock in tests).
  Beepo({
    String? token,
    String? baseUrl,
    this.timeout = const Duration(seconds: 5),
    this.retries = 2,
    this.retryDelay = const Duration(milliseconds: 250),
    this.dryRun = false,
    this.onError,
    String? environment,
    String? release,
    http.Client? httpClient,
  })  : _token = token ?? _nz(_defToken) ?? env.envVar('BEEPO_TOKEN'),
        _base = (baseUrl ?? _nz(_defUrl) ?? env.envVar('BEEPO_URL') ?? defaultBaseUrl).replaceAll(RegExp(r'/+$'), ''),
        environment = _cap(environment ??
            _nz(_defEnv) ??
            env.envVar('BEEPO_ENV') ??
            (_isProduct ? 'production' : (_isFlutter ? 'development' : null))),
        release = _cap(release ?? _nz(_defRelease) ?? env.envVar('BEEPO_RELEASE')),
        _http = httpClient ?? http.Client(),
        _ownsHttp = httpClient == null;

  /// Closes the HTTP client (only if Beepo created it).
  void close() {
    if (_ownsHttp) _http.close();
  }

  void _report(BeepoException e) {
    if (_reporting) return;
    _reporting = true;
    try {
      onError?.call(e);
    } catch (_) {
    } finally {
      _reporting = false;
    }
  }

  SendResult _fail(BeepoException e) {
    _report(e);
    return SendResult(ok: false, status: e.status, error: e.message);
  }

  /// Sends one event. Never throws: failures return `SendResult(ok: false)` and go to [onError],
  /// so it's safe to call without await right after the thing happened.
  Future<SendResult> send(BeepoEvent event) => _post(event, retry429: true);

  /// Shorthand for `send(BeepoEvent(title))`.
  Future<SendResult> sendTitle(String title) => send(BeepoEvent(title));

  /// A sender that presets [topic] (and optionally group, priority, url, image) on every event.
  /// Fields set on the event win over the presets.
  TopicSender topic(String topic, {String? group, Priority? priority, String? url, String? image}) =>
      TopicSender._(this, topic, group, priority, url, image);

  Future<SendResult> _post(BeepoEvent input, {required bool retry429}) async {
    final e = input.copyWith(environment: input.environment ?? environment, release: input.release ?? release);
    final errs = validate(e);
    if (errs.isNotEmpty) return _fail(BeepoException('invalid event: ${errs.join('; ')}', 400, errs));
    final body = jsonEncode(e.toJson());
    if (dryRun) {
      // ignore: avoid_print
      print('[beepo dry-run] $body');
      return const SendResult(ok: true);
    }
    final token = _token;
    if (token == null || token.isEmpty) {
      return _fail(BeepoException('missing token: pass Beepo(token: ...) or --dart-define=BEEPO_TOKEN=...'));
    }
    final key = _uuid(); // same key on every retry, so retries never double-post
    var last = BeepoException('not sent');
    final rnd = Random();
    for (var attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        final ms = min(4000, retryDelay.inMilliseconds * pow(2, attempt - 1)) * (0.5 + rnd.nextDouble());
        await Future<void>.delayed(Duration(milliseconds: ms.round()));
      }
      try {
        final res = await _http
            .post(Uri.parse('$_base/v1/events'),
                headers: {
                  'authorization': 'Bearer $token',
                  'content-type': 'application/json',
                  'idempotency-key': key,
                },
                body: body)
            .timeout(timeout);
        final j = _json(res.bodyBytes);
        if (res.statusCode == 202 || res.statusCode == 409) {
          return SendResult(
            ok: true,
            id: j['id'] as String?,
            chatId: j['chat_id'] as String?,
            chatIds: (j['chat_ids'] as List?)?.cast<String>(),
            topic: j['topic'] as String?,
            groupId: (j['group_id'] ?? j['thread_id']) as String?,
            status: res.statusCode,
          );
        }
        last = _httpError(res.statusCode, j);
        if (res.statusCode == 401) {
          last = BeepoException('${last.message} (check the token; rotate it in the app if lost)', 401, last.details);
        }
        if (res.statusCode == 429) {
          if (!retry429) break;
          final ra = int.tryParse(res.headers['retry-after'] ?? '') ?? 0;
          if (ra > 0) await Future<void>.delayed(Duration(seconds: min(ra, 10)));
          continue;
        }
        if (res.statusCode < 500) break; // other 4xx: retrying won't help
      } on TimeoutException {
        last = BeepoException('network error: timed out after ${timeout.inMilliseconds} ms');
      } catch (err) {
        last = BeepoException('network error: $err');
      }
    }
    return _fail(last);
  }

  /// Sends an error: anything that was thrown becomes a card with type, message and readable stack.
  /// Secrets, card numbers and emails are hidden first. Repeats of the same error fold into one card
  /// ("×50") and one push. Never throws. Sends nothing when the environment is "development"
  /// (pass `dev: true` to send anyway). Not retried on 429, so a crash loop can't amplify.
  ///
  /// Defaults: event `error.<type>` (e.g. error.state_error), title "StateError: message",
  /// priority high, group `err-<fingerprint>`, no topic. Pass [event] to override any field
  /// (its title replaces the default one).
  ///
  /// ```dart
  /// try {
  ///   await checkout(order);
  /// } catch (err, stack) {
  ///   beepo.sendError(err, stackTrace: stack, data: {'order': order.id});
  ///   rethrow;
  /// }
  /// ```
  Future<SendResult> sendError(
    Object error, {
    StackTrace? stackTrace,
    BeepoEvent? event,
    Map<String, Object?>? data,
    String? topic,
    String? fingerprint,
    bool handled = true,
    Scrub scrub = Scrub.on,
    bool dev = false,
  }) =>
      _error(error, stackTrace,
          event: event, data: data, topic: topic, fingerprint: fingerprint, handled: handled, scrub: scrub, dev: dev);

  Future<SendResult> _error(
    Object error,
    StackTrace? stackTrace, {
    BeepoEvent? event,
    Map<String, Object?>? data,
    String? topic,
    String? fingerprint,
    bool handled = true,
    Scrub scrub = Scrub.on,
    bool dev = false,
  }) async {
    if (_reporting) return const SendResult(ok: true, skipped: 'loop');
    try {
      final envName = event?.environment ?? environment;
      if (envName == 'development' && !dev) return const SendResult(ok: true, skipped: 'development');
      var info = toErrorInfo(error, stackTrace, scrub: scrub, handled: handled, fingerprint: fingerprint);
      final now = DateTime.now().millisecondsSinceEpoch;
      final seen = _recent[info.fingerprint];
      if (seen != null && now < seen.until) {
        _recent[info.fingerprint] = (until: seen.until, extra: seen.extra + 1);
        return SendResult(ok: true, skipped: 'repeat', fingerprint: info.fingerprint);
      }
      if (_recent.length > 200) _recent.clear();
      _recent[info.fingerprint] = (until: now + 2000, extra: 0);
      if (seen != null && seen.extra > 0) info = info.withRepeat(1 + seen.extra);
      final title = cut(
          info.message.isNotEmpty ? '${info.name}: ${info.message.replaceAll(RegExp(r'\s+'), ' ')}' : info.name, 120);
      final base = BeepoEvent(
        title,
        event: 'error.${snakeName(info.name)}',
        message: info.message.isNotEmpty ? cut(info.message, 4096) : null,
        priority: Priority.high,
        group: 'err-${info.fingerprint}',
      );
      final o = event;
      final merged = BeepoEvent(
        o != null && o.title.isNotEmpty ? o.title : base.title,
        event: o?.event ?? base.event,
        message: o?.message ?? base.message,
        priority: o?.priority ?? base.priority,
        topic: topic ?? o?.topic,
        group: o?.group ?? base.group,
        data: {...?o?.data, ...?data}.isEmpty ? null : {...?o?.data, ...?data},
        actions: o?.actions,
        url: o?.url,
        image: o?.image,
        timestamp: o?.timestamp,
        environment: envName,
        release: o?.release,
        error: info,
      );
      final r = await _post(merged, retry429: false);
      return withFingerprint(r, info.fingerprint);
    } catch (e) {
      return _fail(BeepoException('sendError failed: $e'));
    }
  }

  /// Runs [body] in a zone that reports uncaught async errors (handled: false) and then passes them to
  /// [onUncaught] (default: print). Use it around `runApp()` or your server's main.
  ///
  /// ```dart
  /// void main() => beepo.guard(() => runApp(const MyApp()));
  /// ```
  void guard(void Function() body, {void Function(Object error, StackTrace stack)? onUncaught, String? topic}) {
    runZonedGuarded(body, (err, stack) {
      reportUncaught(err, stack, caughtBy: 'zone', topic: topic);
      if (onUncaught != null) {
        onUncaught(err, stack);
      } else {
        // ignore: avoid_print
        print('Uncaught error: $err\n$stack');
      }
    });
  }

  /// Reports an error nobody caught (handled: false). Wire it to Flutter's global handlers:
  ///
  /// ```dart
  /// FlutterError.onError = (d) {
  ///   beepo.reportUncaught(d.exception, d.stack, caughtBy: 'FlutterError');
  ///   FlutterError.presentError(d);
  /// };
  /// PlatformDispatcher.instance.onError = (e, s) {
  ///   beepo.reportUncaught(e, s, caughtBy: 'PlatformDispatcher');
  ///   return false;
  /// };
  /// ```
  Future<SendResult> reportUncaught(Object error, StackTrace? stack, {String? caughtBy, String? topic}) =>
      _error(error, stack, handled: false, topic: topic, data: caughtBy == null ? null : {'caught_by': caughtBy});

  /// Names and brands this source's own chat. [icon] is a preset ([ChatIcon]), one emoji, or an
  /// https:// URL of a PNG/JPEG/WebP ≤ 1 MB. Pass `clearIcon: true` to go back to automatic.
  /// Never throws.
  Future<SendResult> setChat({String? name, String? icon, bool clearIcon = false}) async {
    final errs = <String>[];
    if (name != null && (name.trim().isEmpty || name.length > 60)) errs.add('name: string, 1 to 60 chars');
    if (icon != null && (icon.isEmpty || icon.length > 2048 || icon.startsWith('http://'))) {
      errs.add('icon: a preset name ("cart"), one emoji ("🛒"), an https:// picture URL');
    }
    if (name == null && icon == null && !clearIcon) errs.add('pass name and/or icon');
    if (errs.isNotEmpty) return _fail(BeepoException('invalid chat settings: ${errs.join('; ')}', 400, errs));
    final body = jsonEncode({if (name != null) 'name': name, if (icon != null || clearIcon) 'icon': icon});
    if (dryRun) {
      // ignore: avoid_print
      print('[beepo dry-run] setChat $body');
      return const SendResult(ok: true);
    }
    final token = _token;
    if (token == null || token.isEmpty) return _fail(BeepoException('missing token'));
    try {
      final res = await _http
          .patch(Uri.parse('$_base/v1/chat'),
              headers: {'authorization': 'Bearer $token', 'content-type': 'application/json'}, body: body)
          .timeout(timeout < const Duration(seconds: 10) ? const Duration(seconds: 10) : timeout);
      final j = _json(res.bodyBytes);
      if (res.statusCode >= 200 && res.statusCode < 300) {
        return SendResult(ok: true, status: res.statusCode, chatId: (j['chat'] as Map?)?['id'] as String?);
      }
      return _fail(_httpError(res.statusCode, j));
    } catch (e) {
      return _fail(BeepoException('network error: $e'));
    }
  }
}

/// Sender with a preset topic, from [Beepo.topic].
class TopicSender {
  final Beepo _b;
  final String topic;
  final String? _group, _url, _image;
  final Priority? _priority;
  TopicSender._(this._b, this.topic, this._group, this._priority, this._url, this._image);

  BeepoEvent _apply(BeepoEvent e) => e.copyWith(
        topic: e.topic ?? topic,
        group: e.group ?? _group,
        priority: e.priority ?? _priority,
        url: e.url ?? _url,
        image: e.image ?? _image,
      );

  Future<SendResult> send(BeepoEvent event) => _b.send(_apply(event));
  Future<SendResult> sendTitle(String title) => send(BeepoEvent(title));

  /// [Beepo.sendError] with this topic and the presets.
  Future<SendResult> sendError(Object error,
          {StackTrace? stackTrace,
          BeepoEvent? event,
          Map<String, Object?>? data,
          String? fingerprint,
          bool dev = false}) =>
      _b._error(error, stackTrace,
          topic: topic, data: data, fingerprint: fingerprint, dev: dev, event: _apply(event ?? const BeepoEvent('')));
}

/// The API sends UTF-8 JSON without a charset, so decode the bytes (http would assume latin-1).
Map<String, Object?> _json(List<int> bytes) {
  try {
    final v = jsonDecode(utf8.decode(bytes, allowMalformed: true));
    return v is Map ? v.cast<String, Object?>() : const {};
  } catch (_) {
    return const {};
  }
}

BeepoException _httpError(int status, Map<String, Object?> j) {
  final errors = j['errors'];
  final detail = errors is List && errors.isNotEmpty
      ? ': ${errors.map((x) => x is Map ? '${x['field'] ?? 'body'}: ${x['message']}' : '$x').join('; ')}'
      : '';
  return BeepoException('${j['error'] ?? 'HTTP $status'}$detail', status, errors);
}

String _uuid() {
  final r = Random.secure();
  final b = List<int>.generate(16, (_) => r.nextInt(256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  final h = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
  return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}';
}

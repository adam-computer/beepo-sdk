import 'dart:convert';

import 'package:crypto/crypto.dart';

/// Header carrying the HMAC signature on action requests.
const signatureHeader = 'x-beepo-signature';

/// Checks an X-Beepo-Signature header (`t=<unix>,v1=<hex hmac-sha256 of "t.body">`).
/// Server-side only (a Dart backend that receives button taps): never ship the signing secret in an app.
/// Pass the raw body exactly as received. False on a bad, missing or stale (> [tolerance]) signature.
bool verifySignature({
  required String body,
  required String? signature,
  required String secret,
  Duration tolerance = const Duration(minutes: 5),
  DateTime? now,
}) {
  final parts = <String, String>{};
  for (final p in (signature ?? '').split(',')) {
    final i = p.indexOf('=');
    if (i > 0) parts[p.substring(0, i).trim()] = p.substring(i + 1).trim();
  }
  final t = int.tryParse(parts['t'] ?? '');
  final v1 = parts['v1'];
  if (t == null || t == 0 || v1 == null || v1.isEmpty || secret.isEmpty) return false;
  final nowSec = (now ?? DateTime.now()).millisecondsSinceEpoch ~/ 1000;
  if ((nowSec - t).abs() > tolerance.inSeconds) return false;
  final expected = Hmac(sha256, utf8.encode(secret)).convert(utf8.encode('${parts['t']}.$body')).toString();
  if (expected.length != v1.length) return false;
  var diff = 0;
  for (var i = 0; i < expected.length; i++) {
    diff |= expected.codeUnitAt(i) ^ v1.codeUnitAt(i);
  }
  return diff == 0;
}

/// The verified body Beepo POSTs when a button is tapped.
class ActionRequest {
  final String eventId;
  final String event;
  final String actionId;
  final Map<String, Object?>? payload;
  final String user;
  final String timestamp;

  ActionRequest.fromJson(Map<String, Object?> j)
      : eventId = j['event_id'] as String,
        event = j['event'] as String,
        actionId = j['action_id'] as String,
        payload = (j['payload'] as Map?)?.cast<String, Object?>(),
        user = j['user'] as String,
        timestamp = '${j['timestamp']}';
}

/// Verifies and parses an action request. Returns null when the signature is bad.
ActionRequest? parseActionRequest({required String body, required String? signature, required String secret}) {
  if (!verifySignature(body: body, signature: signature, secret: secret)) return null;
  return ActionRequest.fromJson((jsonDecode(body) as Map).cast<String, Object?>());
}

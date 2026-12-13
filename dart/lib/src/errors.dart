import 'dart:convert';

import 'package:crypto/crypto.dart';

import 'env.dart' as env;

/// The `error` field on an event: what sendError() sends. Same shape as `@getbeepo/sdk`.
class ErrorInfo {
  /// The error's type, e.g. "StateError", "FormatException".
  final String name;
  final String message;
  final String? stack;

  /// A code when the error has one (e.g. PlatformException.code), ≤ 64 chars.
  final String? code;

  /// Groups repeats: same fingerprint = same error. ≤ 64 chars.
  final String fingerprint;

  /// false when caught by guard() or a global handler (nobody handled it).
  final bool handled;

  /// e.g. "dart 3.6.0 (ios)".
  final String? runtime;

  /// How many times it happened since the last send (repeats within 2 s are counted locally).
  final int? repeat;

  const ErrorInfo({
    required this.name,
    required this.message,
    this.stack,
    this.code,
    required this.fingerprint,
    this.handled = true,
    this.runtime,
    this.repeat,
  });

  ErrorInfo withRepeat(int n) => ErrorInfo(
      name: name,
      message: message,
      stack: stack,
      code: code,
      fingerprint: fingerprint,
      handled: handled,
      runtime: runtime,
      repeat: n);

  Map<String, Object?> toJson() => {
        'name': name,
        'message': message,
        if (stack != null) 'stack': stack,
        if (code != null) 'code': code,
        'fingerprint': fingerprint,
        'handled': handled,
        if (runtime != null) 'runtime': runtime,
        if (repeat != null) 'repeat': repeat,
      };
}

/// Scrubbing for sendError(). [Scrub.on] (default) hides secrets, card numbers and emails;
/// [Scrub.keepEmails] keeps emails; [Scrub.off] sends text as-is; [Scrub.custom] adds your own rule after the built-in ones.
class Scrub {
  final bool enabled;
  final bool emails;
  final String Function(String)? extra;
  const Scrub._(this.enabled, this.emails, this.extra);
  static const on = Scrub._(true, true, null);
  static const keepEmails = Scrub._(true, false, null);
  static const off = Scrub._(false, false, null);
  factory Scrub.custom(String Function(String) rule, {bool emails = true}) => Scrub._(true, emails, rule);

  String apply(String s) {
    if (!enabled) return s;
    final out = scrubText(s, emails: emails);
    return extra == null ? out : extra!(out);
  }
}

const _hidden = '[hidden]';
final _secretKey = RegExp(
    r'(secret|token|passw(or)?d|^pwd$|api[-_]?key|^auth$|authorization|cookie|signature|private[-_]?key|credential|card[-_]?(number|num|no)$|^pan$|^cvc$|^cvv$|iban|^ssn$)',
    caseSensitive: false);
final _emailKey = RegExp(r'e[-_]?mail(_address)?$', caseSensitive: false);
final _email = RegExp(r'[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}', caseSensitive: false);
final _tokens = [
  RegExp(r'\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}\b'),
  RegExp(r'\bwhsec_[A-Za-z0-9]{8,}\b'),
  RegExp(r'\bbeepo_(?:tk|sk)_[A-Za-z0-9_-]{8,}\b'),
  RegExp(r'\bgh[pousr]_[A-Za-z0-9]{20,}\b'),
  RegExp(r'\bxox[abprs]-[A-Za-z0-9-]{10,}\b'),
  RegExp(r'\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b'),
  RegExp(r'\bAKIA[0-9A-Z]{16}\b'),
  RegExp(r'\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b'),
  RegExp(r'\bBearer\s+[A-Za-z0-9._~+/=-]{12,}', caseSensitive: false),
];
final _dbUrl = RegExp(r'\b([a-z][a-z0-9+.-]*://[^\s:/@]+:)[^\s@/]+@', caseSensitive: false);
final _card = RegExp(r'\b\d(?:[ -]?\d){12,18}\b');
final _home = RegExp(r'(/(?:Users|home)/)[^/\s]+/');

bool _luhn(String digits) {
  var sum = 0;
  var dbl = false;
  for (var i = digits.length - 1; i >= 0; i--) {
    var d = digits.codeUnitAt(i) - 48;
    if (dbl && (d *= 2) > 9) d -= 9;
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 == 0;
}

/// Hides token shapes, passwords in URLs, Luhn-valid card numbers, emails (unless [emails] is false) and home folder names.
String scrubText(String s, {bool emails = true}) {
  var out = s;
  for (final re in _tokens) {
    out = out.replaceAll(re, _hidden);
  }
  out = out.replaceAllMapped(_dbUrl, (m) => '${m[1]}$_hidden@');
  if (emails) out = out.replaceAll(_email, _hidden);
  out = out.replaceAllMapped(_card, (m) {
    final d = m[0]!.replaceAll(RegExp(r'\D'), '');
    return d.length >= 13 && d.length <= 19 && _luhn(d) ? _hidden : m[0]!;
  });
  return out.replaceAll(_home, '~/');
}

/// Deep copy with secret keys hidden and every string passed through [scrubText].
Object? scrubValue(Object? v, {bool emails = true, String? key, int depth = 0}) {
  final empty = v == null || v == '';
  if (key != null && !empty && (_secretKey.hasMatch(key) || (emails && _emailKey.hasMatch(key)))) return _hidden;
  if (v is String) return scrubText(v, emails: emails);
  if (depth > 6) return '[…]';
  if (v is List) return v.map((x) => scrubValue(x, emails: emails, depth: depth + 1)).toList();
  if (v is Map) {
    return {
      for (final e in v.entries) '${e.key}': scrubValue(e.value, emails: emails, key: '${e.key}', depth: depth + 1)
    };
  }
  return v;
}

String cut(String s, int n) => s.length > n ? '${s.substring(0, n - 1)}…' : s;

String snakeName(String s) {
  final out = s
      .replaceAllMapped(RegExp(r'([a-z0-9])([A-Z])'), (m) => '${m[1]}_${m[2]}')
      .replaceAll(RegExp(r'[^A-Za-z0-9]+'), '_')
      .replaceAll(RegExp(r'^_+|_+$'), '')
      .toLowerCase();
  final short = out.length > 58 ? out.substring(0, 58) : out;
  return short.isEmpty ? 'error' : short;
}

/// One Dart VM stack frame.
class StackFrame {
  final String fn;
  final String file;
  final int? line;
  final int? col;
  final String raw;
  const StackFrame(this.fn, this.file, this.line, this.col, this.raw);
}

final _vmFrame = RegExp(r'^#\d+\s+(.+?) \((.+?)(?::(\d+))?(?::(\d+))?\)\s*$');

/// Parses Dart VM stack lines (`#0  main (package:app/main.dart:3:5)`). Lines it can't read are skipped.
List<StackFrame> parseStack(String? stack) {
  if (stack == null) return const [];
  final out = <StackFrame>[];
  for (final raw in stack.split('\n')) {
    final m = _vmFrame.firstMatch(raw);
    if (m != null) {
      out.add(StackFrame(m[1]!, m[2]!, int.tryParse(m[3] ?? ''), int.tryParse(m[4] ?? ''), raw.trim()));
    }
  }
  return out;
}

/// True for frames from your own code: not dart:, Flutter, this SDK or common plumbing packages.
bool isOwnFrame(StackFrame f) => !RegExp(
        r'^dart:|^package:(flutter|flutter_test|beepo|http|async|stack_trace|test_api|matcher)/|<asynchronous suspension>')
    .hasMatch(f.file);

/// Replaces numbers, ids, UUIDs, hex and quoted values with ?, so "user 42 not found" and "user 43 not found" group together.
String normalizeMessage(String m) {
  final s = m
      .replaceAll(RegExp(r'''(["'`]).*?\1'''), '?')
      .replaceAll(
          RegExp(r'\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b', caseSensitive: false), '?')
      .replaceAll(RegExp(r'\b(?:0x)?[0-9a-f]{8,}\b', caseSensitive: false), '?')
      .replaceAll(RegExp(r'\d+'), '?');
  return s.length > 500 ? s.substring(0, 500) : s;
}

/// First 16 hex chars of SHA-256 over name, normalized message and the top own frame (function@file, no line).
/// Same recipe as the TypeScript SDK.
String errorFingerprint(String name, String message, String? stack) {
  StackFrame? top;
  for (final f in parseStack(stack)) {
    if (isOwnFrame(f)) {
      top = f;
      break;
    }
  }
  final file = top?.file.replaceFirst(RegExp(r'^.*/(?=[^/]+$)'), '') ?? '';
  final input = '$name|${normalizeMessage(message)}|${top != null ? '${top.fn}@$file' : ''}';
  return sha256.convert(utf8.encode(input)).toString().substring(0, 16);
}

/// Trims a stack: drops file://, keeps the first 40 and last 5 lines, ≤ 8 KB.
String? trimStack(String? stack, [int max = 8 * 1024]) {
  if (stack == null || stack.trim().isEmpty) return null;
  var s = stack.replaceAll('file://', '').trimRight();
  var lines = s.split('\n');
  if (lines.length > 46) {
    lines = [...lines.sublist(0, 40), '    … ${lines.length - 45} more lines', ...lines.sublist(lines.length - 5)];
  }
  s = lines.join('\n');
  while (s.length > max && lines.length > 2) {
    lines.removeAt(lines.length - 2);
    s = lines.join('\n');
  }
  return s.length > max ? s.substring(0, max) : s;
}

/// Turns anything that was thrown (plus its stack) into an [ErrorInfo], scrubbed and trimmed.
ErrorInfo toErrorInfo(Object error, StackTrace? stackTrace,
    {Scrub scrub = Scrub.on, bool handled = true, String? fingerprint}) {
  var captured = false;
  var st = stackTrace;
  if (st == null && error is Error) st = error.stackTrace;
  if (st == null || st.toString().trim().isEmpty) {
    st = StackTrace.current;
    captured = true;
  }
  var name = error.runtimeType.toString();
  if (name.startsWith('_')) name = name.substring(1); // _Exception → Exception, _TypeError → TypeError
  var message = error is String ? error : _describe(error);
  if (error is String) name = 'Error';
  // "Exception: boom" → "boom"; "FormatException: bad" → "bad".
  for (final p in ['$name: ', 'Exception: ', 'Bad state: ', 'Unsupported operation: ']) {
    if (message.startsWith(p)) {
      message = message.substring(p.length);
      break;
    }
  }
  var stack = trimStack(scrub.apply(st.toString()));
  if (captured) {
    final own = stack?.split('\n').where((l) => !l.contains('package:beepo/')).join('\n');
    stack = '(captured where sendError() was called, not thrown)\n$own';
  }
  final code = _code(error);
  message = cut(scrub.apply(message), 2000);
  name = cut(name, 120);
  return ErrorInfo(
    name: name,
    message: message,
    stack: stack,
    code: code == null ? null : cut(code, 64),
    fingerprint: cut(fingerprint ?? errorFingerprint(name, message, stack), 64),
    handled: handled,
    runtime: env.runtimeName(),
  );
}

String _describe(Object e) {
  try {
    return e.toString();
  } catch (_) {
    return 'Instance of ${e.runtimeType}';
  }
}

/// PlatformException, HttpException-likes and others expose a `code`; read it without depending on Flutter.
String? _code(Object e) {
  try {
    final c = (e as dynamic).code;
    if (c is String || c is num) return '$c';
  } catch (_) {}
  return null;
}

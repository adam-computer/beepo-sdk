import 'dart:convert';

import 'event.dart';

final _topicRe = RegExp(r'^[a-z0-9][a-z0-9_-]*(\.[a-z0-9_-]+)*$');
final _eventRe = RegExp(r'^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$');

int _size(Object? v) {
  try {
    return jsonEncode(v).length;
  } catch (_) {
    return -1; // not JSON-encodable
  }
}

/// Returns a list of problems with an event (empty = valid), without sending it.
/// Same rules and limits as the Beepo API.
List<String> validate(BeepoEvent e) {
  final errs = <String>[];
  final ev = e.event;
  if (ev != null && (!_eventRe.hasMatch(ev) || ev.length > 64)) {
    errs.add(
        'event: use a dotted name like "order.paid" (letters, digits, - and _), ≤ 64 chars; got ${jsonEncode(ev)}');
  }
  if (e.title.isEmpty || e.title.length > 120) errs.add('title: required string, 1 to 120 chars');
  if (e.message != null && e.message!.length > 4096) errs.add('message: string, ≤ 4096 chars');
  final t = e.topic;
  if (t != null && (!_topicRe.hasMatch(t.trim().toLowerCase()) || t.length > 64)) {
    errs.add(
        'topic: a name like "payments" or "billing.refunds" (letters, digits, - _ and dots), ≤ 64 chars; got ${jsonEncode(t)}');
  }
  if (e.group != null && (e.group!.isEmpty || e.group!.length > 128)) errs.add('group: string, 1 to 128 chars');
  if (e.data != null) {
    final s = _size(e.data);
    if (s < 0) {
      errs.add('data: values must be JSON (strings, numbers, bools, lists, maps)');
    } else if (s > 16 * 1024) {
      errs.add('data: ≤ 16 KB as JSON');
    }
  }
  for (final (k, v) in [('url', e.url), ('image', e.image)]) {
    if (v != null && !v.startsWith('https://')) errs.add('$k: must start with https://');
  }
  for (final (k, v) in [('environment', e.environment), ('release', e.release)]) {
    if (v != null && (v.isEmpty || v.length > 32)) errs.add('$k: string, 1 to 32 chars');
  }
  if (e.error != null && _size(e.error!.toJson()) > 24 * 1024) errs.add('error: ≤ 24 KB as JSON');
  final actions = e.actions;
  if (actions != null) {
    if (actions.length > 3) {
      errs.add('actions: at most 3 buttons');
    } else {
      for (var i = 0; i < actions.length; i++) {
        final a = actions[i];
        if (a.id.isEmpty || a.id.length > 64) errs.add('actions.$i.id: required string, ≤ 64 chars');
        if (a.label.isEmpty || a.label.length > 40) errs.add('actions.$i.label: required string, ≤ 40 chars');
        if (a.url != null && !a.url!.startsWith('https://')) {
          errs.add("actions.$i.url: must start with https:// (or leave it out to use the source's action URL)");
        }
        if (a.payload != null) {
          final s = _size(a.payload);
          if (s < 0) {
            errs.add('actions.$i.payload: values must be JSON');
          } else if (s > 4 * 1024) {
            errs.add('actions.$i.payload: ≤ 4 KB as JSON');
          }
        }
      }
    }
  }
  return errs;
}

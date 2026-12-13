import 'dart:io' show Platform;

String? envVar(String key) {
  final v = Platform.environment[key];
  return v == null || v.isEmpty ? null : v;
}

/// e.g. "dart 3.6.0 (ios)".
String? runtimeName() {
  try {
    return 'dart ${Platform.version.split(' ').first} (${Platform.operatingSystem})';
  } catch (_) {
    return 'dart';
  }
}

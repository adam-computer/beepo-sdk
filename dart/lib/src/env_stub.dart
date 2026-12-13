/// Web and other platforms without dart:io: no process environment.
String? envVar(String key) => null;

/// Runtime chip on error cards.
String? runtimeName() => 'dart web';

/// Send events from your Dart or Flutter app to your phone with Beepo (https://beepo.dev).
///
/// ```dart
/// final beepo = Beepo(token: 'beepo_tk_...');
/// await beepo.send(BeepoEvent('New signup', data: {'plan': 'pro'}));
/// ```
library;

export 'src/client.dart';
export 'src/errors.dart'
    show
        ErrorInfo,
        Scrub,
        scrubText,
        scrubValue,
        normalizeMessage,
        errorFingerprint,
        parseStack,
        StackFrame,
        trimStack,
        toErrorInfo;
export 'src/event.dart';
export 'src/signature.dart';
export 'src/validate.dart';

// Run: dart run example/main.dart  (with BEEPO_TOKEN set, or --define=BEEPO_TOKEN=... when compiled)
import 'package:beepo/beepo.dart';

Future<void> main() async {
  final beepo = Beepo(onError: (e) => print('beepo: $e'));

  final r = await beepo.send(BeepoEvent(
    'New signup',
    event: 'user.signup',
    topic: 'signups',
    data: {'plan': 'pro', 'country': 'NL'},
    actions: const [
      BeepoAction(id: 'welcome', label: 'Send welcome', payload: {'user': 42})
    ],
  ));
  print(r);

  try {
    throw StateError('payment provider timed out');
  } catch (e, s) {
    print(await beepo.sendError(e, stackTrace: s, data: {'order': 1042}, dev: true));
  }
  beepo.close();
}

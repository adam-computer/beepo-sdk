# beepo

Send events from your Dart or Flutter app to your phone with [Beepo](https://beepo.dev): cards with fields and action buttons, topics, groups, and error reports. Works on Flutter (iOS, Android, web, desktop) and Dart servers. The Dart twin of [`@getbeepo/sdk`](https://www.npmjs.com/package/@getbeepo/sdk).

**Docs:** [docs.beepo.dev](https://docs.beepo.dev) · [HTTP API](https://docs.beepo.dev/api)

```bash
dart pub add beepo     # or: flutter pub add beepo
```

> **Read this before shipping a token inside an app.** A source token (`beepo_tk_…`) is a secret. Anyone who unpacks your app can read it and use it to send events to that chat (and rename it), which burns your quota and pushes to your phone. It can't read anything or trigger actions. Fine for your own apps, internal builds and personal projects; for an app you hand out to the public, send events from your backend instead, or use a separate source whose token you can rotate in the Beepo app if it's abused. Publishable, send-only keys for client apps are planned.

## Send an event

```dart
import 'package:beepo/beepo.dart';

final beepo = Beepo(token: 'beepo_tk_...');
// or: flutter run --dart-define=BEEPO_TOKEN=beepo_tk_...  then  Beepo()

beepo.sendTitle('Deploy finished');

beepo.send(BeepoEvent(
  'New signup',
  event: 'user.signup',
  topic: 'signups',
  data: {'plan': 'pro', 'country': 'NL'},
  url: 'https://admin.example.com/users/42',
));
```

`send()` never throws, so you can fire and forget it. It returns a `SendResult` (`ok`, `id`, `error`), and failures also go to `onError`. Network errors, 429 and 5xx are retried (twice by default) with one idempotency key, so an event is never posted twice.

| Field | | |
| --- | --- | --- |
| `title` | **required** | What happened, ≤ 120 chars |
| `event` | default `notification` | Dotted name like `order.paid`, used for muting and counters |
| `message` | | Body text (markdown subset), ≤ 4 KB |
| `priority` | `Priority.low / normal / high` | `high` for things that need action |
| `topic` | | Routes by subject across apps, e.g. `payments` |
| `group` | | Stable key that folds related events into one card, e.g. `order-1042` |
| `data` | | Key/value fields shown on the card, ≤ 16 KB as JSON |
| `url`, `image` | https | Card's **Open** link and picture |
| `actions` | ≤ 3 | Buttons, see below |
| `environment`, `release` | | Default from the client, see [Options](#options) |

Events are checked before sending with the same limits as the API; `validate(event)` gives you the list of problems without sending.

## Topics

```dart
final orders = beepo.topic('orders', group: 'order-${order.id}');
await orders.sendTitle('Order placed');
await orders.send(const BeepoEvent('Payment failed', priority: Priority.high)); // same card
```

## Action buttons

```dart
beepo.send(BeepoEvent(
  'Payment failed for #1042',
  event: 'payment.failed',
  priority: Priority.high,
  actions: const [
    BeepoAction(id: 'refund', label: 'Refund', style: ActionStyle.danger, confirm: true, payload: {'order': 1042}),
  ],
));
```

Tapping a button POSTs a signed request to the source's **action URL** (set in the app under Chat settings). That URL is your server. If it's a Dart server, verify it with the signing secret (`beepo_sk_…`, server only, never in an app):

```dart
// shelf
final action = parseActionRequest(
  body: await request.readAsString(),
  signature: request.headers[signatureHeader],
  secret: Platform.environment['BEEPO_SIGNING_SECRET']!,
);
if (action == null) return Response(401);
if (action.actionId == 'refund') await refund(action.payload!['order']);
return Response.ok('{"ok":true}');
```

## Errors

```dart
try {
  await checkout(order);
} catch (err, stack) {
  beepo.sendError(err, stackTrace: stack, data: {'order': order.id});
  rethrow;
}
```

The card shows the error's type, message and a trimmed stack. Secrets (tokens, keys, passwords in URLs), card numbers and emails are hidden first (`scrub: Scrub.keepEmails` keeps emails, `Scrub.off` turns it off). The same error (type, message without numbers/ids, top frame of your own code) folds into one card with a count. Defaults: event `error.<type>`, priority high, no topic; pass `event: BeepoEvent('Checkout failed', topic: 'payments')` to change any of them.

**Uncaught errors in Flutter**, in `main()`:

```dart
void main() {
  FlutterError.onError = (details) {
    beepo.reportUncaught(details.exception, details.stack, caughtBy: 'FlutterError');
    FlutterError.presentError(details);
  };
  PlatformDispatcher.instance.onError = (error, stack) {
    beepo.reportUncaught(error, stack, caughtBy: 'PlatformDispatcher');
    return false; // keep Flutter's default handling
  };
  runApp(const MyApp());
}
```

On a Dart server, `beepo.guard(() { ...your main... })` runs your code in a zone that reports uncaught async errors.

`sendError()` sends nothing while the environment is `development` (Flutter debug builds), so you don't get pushes from your simulator. Pass `dev: true` to try it.

## Chat name and icon

```dart
await beepo.setChat(name: 'Deploys', icon: '🚀'); // or ChatIcon.rocket, or an https:// picture
```

## Options

```dart
Beepo(
  token: 'beepo_tk_...',      // default: --dart-define=BEEPO_TOKEN, then env BEEPO_TOKEN (servers)
  environment: 'staging',     // default: BEEPO_ENV; else "production" in release builds, "development" in Flutter debug
  release: '1.4.2+31',        // default: BEEPO_RELEASE. Shown on error cards ("first seen in")
  timeout: Duration(seconds: 5),
  retries: 2,
  dryRun: false,              // print instead of sending
  onError: (e) => debugPrint('beepo: $e'),
  httpClient: myClient,       // reuse your own http.Client
);
```

Cards show an environment chip when it isn't `production`.

## License

MIT

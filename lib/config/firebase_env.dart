import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';

import '../firebase_options_staging.dart';

/// `--dart-define=KAZI_FIREBASE_ENV=staging` selects the staging options; anything else keeps the app's own project.
const String kFirebaseEnv = String.fromEnvironment('KAZI_FIREBASE_ENV');

/// Returns explicit options for [env], or null to keep `Firebase.initializeApp()` with no options.
FirebaseOptions? firebaseOptionsFor(
  String env, {
  TargetPlatform? platform,
  FirebaseOptions? staging,
}) {
  switch (env) {
    case '':
    case 'default':
    case 'prod':
      return null;
    case 'staging':
      final options = staging ??
          switch (platform ?? defaultTargetPlatform) {
            TargetPlatform.android => StagingFirebaseOptions.android,
            _ => throw StateError('No staging Firebase options for this platform yet. Add them to lib/firebase_options_staging.dart.'),
          };
      if (!StagingFirebaseOptions.isConfigured(options)) {
        throw StateError(
          'KAZI_FIREBASE_ENV=staging but lib/firebase_options_staging.dart still has placeholders. '
          'Run flutterfire configure --project kazi-staging and fill them in.',
        );
      }
      return options;
    default:
      throw ArgumentError.value(env, 'KAZI_FIREBASE_ENV', 'expected "staging" or nothing');
  }
}

Future<FirebaseApp> initializeFirebase() {
  final options = firebaseOptionsFor(kFirebaseEnv);
  return options == null ? Firebase.initializeApp() : Firebase.initializeApp(options: options);
}

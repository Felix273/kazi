import 'package:firebase_core/firebase_core.dart' show FirebaseOptions;

/// Options for the kazi-staging Firebase project. Placeholders only: generate real values with
/// `flutterfire configure --project kazi-staging` (or copy them from the staging console) and keep
/// them out of commits that also touch production files.
abstract final class StagingFirebaseOptions {
  static const String projectId = 'kazi-staging';

  static const FirebaseOptions android = FirebaseOptions(
    apiKey: 'REPLACE_WITH_STAGING_ANDROID_API_KEY',
    appId: 'REPLACE_WITH_STAGING_ANDROID_APP_ID',
    messagingSenderId: 'REPLACE_WITH_STAGING_SENDER_ID',
    projectId: projectId,
    storageBucket: 'kazi-staging.firebasestorage.app',
  );

  static bool isConfigured(FirebaseOptions options) =>
      options.projectId == projectId &&
      ![options.apiKey, options.appId, options.messagingSenderId].any((value) => value.startsWith('REPLACE_'));
}

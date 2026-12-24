import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kazi/config/firebase_env.dart';
import 'package:kazi/firebase_options_staging.dart';

void main() {
  const configured = FirebaseOptions(
    apiKey: 'test-key',
    appId: '1:1:android:abc',
    messagingSenderId: '1',
    projectId: 'kazi-staging',
    storageBucket: 'kazi-staging.firebasestorage.app',
  );

  test('default environment keeps today\'s behaviour (no explicit options)', () {
    expect(firebaseOptionsFor('', platform: TargetPlatform.android), isNull);
    expect(firebaseOptionsFor('default', platform: TargetPlatform.android), isNull);
    expect(firebaseOptionsFor('prod', platform: TargetPlatform.android), isNull);
  });

  test('staging uses the staging options file for the platform', () {
    final options = firebaseOptionsFor(
      'staging',
      platform: TargetPlatform.android,
      staging: configured,
    );
    expect(options, configured);
    expect(options!.projectId, 'kazi-staging');
  });

  test('staging with unfilled placeholders fails loudly instead of using another project', () {
    expect(
      () => firebaseOptionsFor('staging', platform: TargetPlatform.android),
      throwsA(
        isA<StateError>().having((e) => e.message, 'message', contains('flutterfire configure')),
      ),
    );
  });

  test('staging on a platform without options is an error', () {
    expect(
      () => firebaseOptionsFor('staging', platform: TargetPlatform.iOS),
      throwsA(isA<StateError>()),
    );
  });

  test('an unknown environment name is rejected', () {
    expect(() => firebaseOptionsFor('stagng', platform: TargetPlatform.android), throwsArgumentError);
  });

  test('the checked-in staging options target kazi-staging and contain no real keys', () {
    expect(StagingFirebaseOptions.projectId, 'kazi-staging');
    expect(StagingFirebaseOptions.isConfigured(StagingFirebaseOptions.android), isFalse);
    expect(StagingFirebaseOptions.android.projectId, 'kazi-staging');
    expect(StagingFirebaseOptions.android.apiKey, startsWith('REPLACE_'));
    expect(StagingFirebaseOptions.isConfigured(configured), isTrue);
  });
}

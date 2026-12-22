import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  // The default instance calls us-central1, where Kazi has no functions. That
  // once stopped every email sign-in code from being sent.
  test('every Cloud Functions call uses the africa-south1 region', () {
    final wrong = <String>[];
    var correct = 0;
    for (final file in Directory('lib').listSync(recursive: true)) {
      if (file is! File || !file.path.endsWith('.dart')) continue;
      final source = file.readAsStringSync();
      final all = RegExp(r'FirebaseFunctions\.instance').allMatches(source);
      final regional = RegExp(
        r"FirebaseFunctions\.instanceFor\(\s*region: 'africa-south1',?\s*\)",
      ).allMatches(source);
      correct += regional.length;
      if (all.length != regional.length) wrong.add(file.path);
    }
    expect(wrong, isEmpty);
    expect(correct, greaterThan(0));
  });
}

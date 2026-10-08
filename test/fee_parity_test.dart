import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Percent sets keyed by employer / worker / platform.
typedef FeeSet = ({double employer, double worker, double platform});

double _num(String source, RegExp pattern, String label) {
  final match = pattern.firstMatch(source);
  if (match == null) fail('Could not find $label');
  return double.parse(match.group(1)!);
}

FeeSet parseFeeConfigJs(String source) => (
      employer: _num(source, RegExp(r'EMPLOYER_FEE_PERCENT\s*=\s*([0-9.]+)'), 'EMPLOYER_FEE_PERCENT'),
      worker: _num(source, RegExp(r'WORKER_FEE_PERCENT\s*=\s*([0-9.]+)'), 'WORKER_FEE_PERCENT'),
      platform: _num(source, RegExp(r'PLATFORM_FEE_PERCENT\s*=\s*([0-9.]+)'), 'PLATFORM_FEE_PERCENT'),
    );

FeeSet parseRules(String source) => (
      employer: _num(source, RegExp(r'employerPaysKES - data\.salaryKES \* ([0-9.]+)'), 'rules employerPays factor') - 1,
      worker: 1 - _num(source, RegExp(r'workerEarnsKES - data\.salaryKES \* ([0-9.]+)'), 'rules workerEarns factor'),
      platform: _num(source, RegExp(r'platformFeeKES - data\.salaryKES \* ([0-9.]+)'), 'rules platformFee factor'),
    );

FeeSet parseAppConstants(String source) => (
      employer: _num(source, RegExp(r'employerFeePercent\s*=\s*([0-9.]+)'), 'employerFeePercent'),
      worker: _num(source, RegExp(r'workerFeePercent\s*=\s*([0-9.]+)'), 'workerFeePercent'),
      platform: _num(source, RegExp(r'platformFeePercent\s*=\s*([0-9.]+)'), 'platformFeePercent'),
    );

bool sameFees(FeeSet a, FeeSet b) =>
    (a.employer - b.employer).abs() < 1e-9 &&
    (a.worker - b.worker).abs() < 1e-9 &&
    (a.platform - b.platform).abs() < 1e-9;

void main() {
  group('fee percentages stay in sync', () {
    test('feeConfig.js, firestore.rules and app_constants.dart agree', () {
      final js = parseFeeConfigJs(File('functions/feeConfig.js').readAsStringSync());
      final rules = parseRules(File('firestore.rules').readAsStringSync());
      final dart = parseAppConstants(File('lib/constants/app_constants.dart').readAsStringSync());

      expect(sameFees(js, rules), isTrue, reason: 'feeConfig.js $js vs firestore.rules $rules');
      expect(sameFees(js, dart), isTrue, reason: 'feeConfig.js $js vs app_constants.dart $dart');
    });

    test('no hard-coded fee factors outside the three sources', () {
      final factor = RegExp(r'\*\s*(1\.10|0\.95|0\.15)\b');
      final offenders = <String>[];
      for (final entity in Directory('lib').listSync(recursive: true)) {
        if (entity is! File || !entity.path.endsWith('.dart')) continue;
        if (entity.path.endsWith('app_constants.dart')) continue;
        final lines = entity.readAsLinesSync();
        for (var i = 0; i < lines.length; i++) {
          final line = lines[i];
          if (factor.hasMatch(line) && !line.contains('alpha') && !line.contains('withValues')) {
            offenders.add('${entity.path}:${i + 1}');
          }
        }
      }
      expect(offenders, isEmpty);
    });

    test('the comparison detects a drifted source', () {
      final good = parseFeeConfigJs(
        'const EMPLOYER_FEE_PERCENT = 0.1;\nconst WORKER_FEE_PERCENT = 0.05;\nconst PLATFORM_FEE_PERCENT = 0.15;',
      );
      final driftedRules = parseRules(
        'employerPaysKES - data.salaryKES * 1.12\nworkerEarnsKES - data.salaryKES * 0.95\nplatformFeeKES - data.salaryKES * 0.15',
      );
      final driftedDart = parseAppConstants(
        'employerFeePercent = 0.10;\nworkerFeePercent = 0.05;\nplatformFeePercent = 0.20;',
      );
      expect(sameFees(good, driftedRules), isFalse);
      expect(sameFees(good, driftedDart), isFalse);
    });
  });
}

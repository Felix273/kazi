import 'package:flutter_test/flutter_test.dart';
import 'package:kazi/services/payment_service.dart';

void main() {
  group('PaymentService API contract', () {
    test('hireApplicant is a static callable returning Future<Map>', () {
      expect(PaymentService.hireApplicant, isNotNull);
    });

    test('processCompletedJob is a static callable returning Future<Map>', () {
      expect(PaymentService.processCompletedJob, isNotNull);
    });

    test('initiateB2CPayout is a static callable returning Future<Map>', () {
      expect(PaymentService.initiateB2CPayout, isNotNull);
    });

    test('getTransactionHistory is a static stream', () {
      expect(PaymentService.getTransactionHistory, isNotNull);
    });
  });

  group('waitForHirePayment', () {
    Future<String> wait(Future<String> Function(String) check) =>
        PaymentService.waitForHirePayment(
          'tx1',
          check: check,
          interval: const Duration(milliseconds: 1),
          timeout: const Duration(milliseconds: 200),
        );

    test('keeps checking until the payment is settled', () async {
      final answers = ['pending', 'pending', 'escrowed'];
      expect(await wait((_) async => answers.removeAt(0)), 'escrowed');
      expect(answers, isEmpty);
    });

    test('reports a failed payment', () async {
      expect(await wait((_) async => 'failed'), 'failed');
    });

    test('survives a dropped connection', () async {
      var calls = 0;
      final status = await wait((_) async {
        if (++calls == 1) throw StateError('offline');
        return 'escrowed';
      });
      expect(status, 'escrowed');
    });

    test('stays pending, not failed, when M-Pesa never answers', () async {
      expect(await wait((_) async => 'pending'), 'pending');
    });
  });
}

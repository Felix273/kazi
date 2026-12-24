import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kazi/constants/app_constants.dart';
import 'package:kazi/screens/jobseeker/wallet_screen.dart';
import 'package:kazi/utils/wallet_transaction.dart';

Map<String, dynamic> _tx(String type, double amount, {String? description}) => {
      'type': type,
      'amount': amount,
      'description': ?description,
    };

Future<void> _pumpWallet(
  WidgetTester tester, {
  required String role,
  double balance = 1100,
  List<Map<String, dynamic>> transactions = const [],
}) async {
  tester.view.physicalSize = const Size(900, 2400);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        walletProvider.overrideWith(
          (ref) => Stream.value({
            'balanceKES': balance,
            'totalEarnedKES': 5000.0,
            'totalWithdrawnKES': 200.0,
          }),
        ),
      ],
      child: MaterialApp(
        home: WalletScreen(role: role, transactions: Stream.value(transactions)),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  group('describeWalletTransaction', () {
    test('refund is a credit that names the job', () {
      final view = describeWalletTransaction(
        _tx('refund', 1100, description: 'Refund for Fence'),
        isEmployer: true,
      );
      expect(view.label, 'Refund for Fence');
      expect(view.isCredit, isTrue);
    });

    test('job_payment is a debit for employers and a credit for workers', () {
      expect(describeWalletTransaction(_tx('job_payment', 1100), isEmployer: true).isCredit, isFalse);
      expect(describeWalletTransaction(_tx('job_payment', 1100), isEmployer: false).isCredit, isTrue);
    });

    test('payments that did not go through say so', () {
      final failed = {..._tx('job_payment', 1100), 'status': 'failed'};
      expect(
        describeWalletTransaction(failed, isEmployer: true).note,
        'Failed',
      );
      expect(
        describeWalletTransaction(_tx('earning', 950), isEmployer: false).note,
        isNull,
      );
    });

    test('earning and credit are credits; withdrawal is a debit; description wins for other types', () {
      expect(describeWalletTransaction(_tx('earning', 950), isEmployer: false).isCredit, isTrue);
      expect(describeWalletTransaction(_tx('credit', 10), isEmployer: false).isCredit, isTrue);
      final withdrawal = describeWalletTransaction(_tx('withdrawal', 500), isEmployer: true);
      expect(withdrawal.isCredit, isFalse);
      expect(withdrawal.label, 'M-Pesa withdrawal');
      expect(describeWalletTransaction(_tx('earning', 950, description: 'Payment for Fence'), isEmployer: false).label, 'Payment for Fence');
    });
  });

  group('WalletScreen as an employer', () {
    testWidgets('shows the balance', (tester) async {
      await _pumpWallet(tester, role: AppConstants.roleEmployer);
      expect(find.text('KES 1,100'), findsOneWidget);
    });

    testWidgets('has a visible, tappable Withdraw entry point', (tester) async {
      await _pumpWallet(tester, role: AppConstants.roleEmployer);
      expect(find.text('Withdraw'), findsOneWidget);
      expect(find.text('Send to M-Pesa'), findsOneWidget);
      expect(find.ancestor(of: find.text('Withdraw'), matching: find.byType(InkWell)), findsWidgets);
    });

    testWidgets('lists a refund with a plus sign', (tester) async {
      await _pumpWallet(
        tester,
        role: AppConstants.roleEmployer,
        transactions: [_tx('refund', 1100, description: 'Refund for Fence repair')],
      );
      expect(find.text('Refund for Fence repair'), findsOneWidget);
      expect(find.text('+ KES 1,100'), findsOneWidget);
    });

    testWidgets("shows the employer's own job payment as a debit", (tester) async {
      await _pumpWallet(
        tester,
        role: AppConstants.roleEmployer,
        transactions: [_tx('job_payment', 1100, description: 'Escrow for Fence repair')],
      );
      expect(find.text('- KES 1,100'), findsOneWidget);
    });

    testWidgets('does not show the worker-only "Total earned" metric', (tester) async {
      await _pumpWallet(tester, role: AppConstants.roleEmployer);
      expect(find.text('Total earned'), findsNothing);
    });
  });

  group('WalletScreen as a job seeker', () {
    testWidgets('still shows Total earned and Withdraw, and job_payment stays a credit', (tester) async {
      await _pumpWallet(
        tester,
        role: AppConstants.roleJobseeker,
        transactions: [_tx('job_payment', 950, description: 'Payment for Fence repair')],
      );
      expect(find.text('Total earned'), findsOneWidget);
      expect(find.text('Withdraw'), findsOneWidget);
      expect(find.text('+ KES 950'), findsOneWidget);
    });
  });
}

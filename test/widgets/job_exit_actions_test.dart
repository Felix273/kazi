import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kazi/widgets/job_exit_actions.dart';

Widget _host(Widget child) => MaterialApp(home: Scaffold(body: Center(child: child)));

HiredJobExitButton _button({
  JobExitRole role = JobExitRole.employer,
  String? jobStatus = 'hired',
  String? workStatus,
  String? disputeStatus,
  String? paymentStatus = 'escrowed',
  Future<void> Function()? onConfirmed,
}) {
  return HiredJobExitButton(
    role: role,
    jobStatus: jobStatus,
    workStatus: workStatus,
    disputeStatus: disputeStatus,
    paymentStatus: paymentStatus,
    onConfirmed: onConfirmed ?? () async {},
  );
}

void main() {
  group('canExitHiredJob', () {
    test('only for hired jobs that have not started and are not disputed', () {
      expect(canExitHiredJob(jobStatus: 'hired'), isTrue);
      expect(canExitHiredJob(jobStatus: 'hired', workStatus: 'in_progress'), isFalse);
      expect(canExitHiredJob(jobStatus: 'hired', disputeStatus: 'open'), isFalse);
      expect(canExitHiredJob(jobStatus: 'hired', paymentStatus: 'frozen'), isFalse);
      expect(canExitHiredJob(jobStatus: 'open'), isFalse);
      expect(canExitHiredJob(jobStatus: 'completed'), isFalse);
      expect(canExitHiredJob(jobStatus: 'cancelled'), isFalse);
      expect(canExitHiredJob(jobStatus: null), isFalse);
    });
  });

  group('employer Cancel job action', () {
    testWidgets('is visible on a hired job before check-in', (tester) async {
      await tester.pumpWidget(_host(_button()));
      expect(find.text('Cancel job'), findsOneWidget);
    });

    for (final hidden in <String, HiredJobExitButton>{
      'after check-in': _button(workStatus: 'in_progress'),
      'during a dispute': _button(disputeStatus: 'open'),
      'when escrow is frozen': _button(paymentStatus: 'frozen'),
      'on an open job': _button(jobStatus: 'open'),
      'on a completed job': _button(jobStatus: 'completed'),
      'on a cancelled job': _button(jobStatus: 'cancelled'),
    }.entries) {
      testWidgets('is hidden ${hidden.key}', (tester) async {
        await tester.pumpWidget(_host(hidden.value));
        expect(find.byType(OutlinedButton), findsNothing);
        expect(find.text('Cancel job'), findsNothing);
      });
    }

    testWidgets('confirmation states the full escrow is refunded to the Kazi wallet', (tester) async {
      await tester.pumpWidget(_host(_button()));
      await tester.tap(find.text('Cancel job'));
      await tester.pumpAndSettle();

      expect(find.text('Cancel this hired job?'), findsOneWidget);
      expect(find.textContaining('full escrow will be refunded to your Kazi wallet'), findsOneWidget);
    });

    testWidgets('keeping the job does not call the action', (tester) async {
      var calls = 0;
      await tester.pumpWidget(_host(_button(onConfirmed: () async => calls++)));
      await tester.tap(find.text('Cancel job'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Keep job'));
      await tester.pumpAndSettle();

      expect(calls, 0);
      expect(find.text('Cancel this hired job?'), findsNothing);
    });

    testWidgets('confirming calls the action once and shows the refund message', (tester) async {
      var calls = 0;
      await tester.pumpWidget(_host(_button(onConfirmed: () async => calls++)));
      await tester.tap(find.text('Cancel job'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Cancel job'));
      await tester.pumpAndSettle();

      expect(calls, 1);
      expect(find.textContaining('refunded to your Kazi wallet'), findsOneWidget);
    });

    testWidgets('a server error is shown instead of the success message', (tester) async {
      await tester.pumpWidget(
        _host(_button(onConfirmed: () async => throw StateError('Work has started.'))),
      );
      await tester.tap(find.text('Cancel job'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Cancel job'));
      await tester.pumpAndSettle();

      expect(find.text('Work has started.'), findsOneWidget);
      expect(find.textContaining('refunded'), findsNothing);
    });
  });

  group('worker Withdraw action', () {
    testWidgets('is visible on an accepted job before check-in', (tester) async {
      await tester.pumpWidget(_host(_button(role: JobExitRole.worker)));
      expect(find.text('Withdraw'), findsOneWidget);
    });

    testWidgets('is hidden after check-in and during disputes', (tester) async {
      await tester.pumpWidget(_host(_button(role: JobExitRole.worker, workStatus: 'in_progress')));
      expect(find.text('Withdraw'), findsNothing);

      await tester.pumpWidget(_host(_button(role: JobExitRole.worker, disputeStatus: 'open')));
      expect(find.text('Withdraw'), findsNothing);
    });

    testWidgets('confirmation warns the worker cannot reapply', (tester) async {
      await tester.pumpWidget(_host(_button(role: JobExitRole.worker)));
      await tester.tap(find.text('Withdraw'));
      await tester.pumpAndSettle();

      expect(find.text('Withdraw from this job?'), findsOneWidget);
      expect(find.textContaining('not be able to apply for this job again'), findsOneWidget);
    });

    testWidgets('staying does not call the action; confirming calls it once', (tester) async {
      var calls = 0;
      await tester.pumpWidget(
        _host(_button(role: JobExitRole.worker, onConfirmed: () async => calls++)),
      );
      await tester.tap(find.text('Withdraw'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Stay on job'));
      await tester.pumpAndSettle();
      expect(calls, 0);

      await tester.tap(find.text('Withdraw'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Withdraw'));
      await tester.pumpAndSettle();
      expect(calls, 1);
      expect(find.text('You have withdrawn from this job.'), findsOneWidget);
    });
  });

  group('WorkerWithdrawAction (live job state)', () {
    Future<StreamController<Map<String, dynamic>?>> pumpAction(WidgetTester tester) async {
      final controller = StreamController<Map<String, dynamic>?>();
      addTearDown(controller.close);
      await tester.pumpWidget(
        _host(WorkerWithdrawAction(jobStream: controller.stream, onConfirmed: () async {})),
      );
      return controller;
    }

    testWidgets('is hidden until the job has loaded', (tester) async {
      await pumpAction(tester);
      expect(find.text('Withdraw'), findsNothing);
    });

    testWidgets('is visible for a hired, escrowed, undisputed job', (tester) async {
      final controller = await pumpAction(tester);
      controller.add({'status': 'hired', 'paymentStatus': 'escrowed'});
      await tester.pump();
      expect(find.text('Withdraw'), findsOneWidget);
    });

    testWidgets('is hidden while a dispute is open', (tester) async {
      final controller = await pumpAction(tester);
      controller.add({'status': 'hired', 'paymentStatus': 'escrowed', 'disputeStatus': 'open'});
      await tester.pump();
      expect(find.text('Withdraw'), findsNothing);
    });

    testWidgets('is hidden while escrow is frozen', (tester) async {
      final controller = await pumpAction(tester);
      controller.add({'status': 'hired', 'paymentStatus': 'frozen'});
      await tester.pump();
      expect(find.text('Withdraw'), findsNothing);
    });

    testWidgets('is hidden once work has started or the job is gone', (tester) async {
      final controller = await pumpAction(tester);
      controller.add({'status': 'hired', 'paymentStatus': 'escrowed', 'workStatus': 'in_progress'});
      await tester.pump();
      expect(find.text('Withdraw'), findsNothing);

      controller.add(null);
      await tester.pump();
      expect(find.text('Withdraw'), findsNothing);
    });

    testWidgets('disappears live when a dispute is filed', (tester) async {
      final controller = await pumpAction(tester);
      controller.add({'status': 'hired', 'paymentStatus': 'escrowed'});
      await tester.pump();
      expect(find.text('Withdraw'), findsOneWidget);

      controller.add({'status': 'hired', 'paymentStatus': 'frozen', 'disputeStatus': 'open'});
      await tester.pump();
      await tester.pump();
      expect(find.text('Withdraw'), findsNothing);
    });
  });

  group('JobRefundNote', () {
    testWidgets('shows the refunded amount for a cancelled, refunded job', (tester) async {
      await tester.pumpWidget(
        _host(const JobRefundNote(jobStatus: 'cancelled', paymentStatus: 'refunded', refundedAmountKES: 1100)),
      );
      expect(find.textContaining('KES 1,100 was refunded to your Kazi wallet'), findsOneWidget);
    });

    testWidgets('is hidden for other states', (tester) async {
      for (final state in [('hired', 'escrowed'), ('cancelled', 'not_started'), ('open', 'refunded')]) {
        await tester.pumpWidget(_host(JobRefundNote(jobStatus: state.$1, paymentStatus: state.$2)));
        expect(find.textContaining('refunded'), findsNothing, reason: '$state');
      }
    });
  });
}

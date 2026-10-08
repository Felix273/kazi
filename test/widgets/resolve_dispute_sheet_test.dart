import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kazi/widgets/resolve_dispute_sheet.dart';

Widget _host(Widget child) => MaterialApp(
      home: Scaffold(body: SingleChildScrollView(child: child)),
    );

FilledButton _confirm(WidgetTester tester) =>
    tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Confirm Resolution'));

void main() {
  testWidgets('shows both outcomes and no release checkbox', (tester) async {
    await tester.pumpWidget(_host(ResolveDisputeSheet(onSubmit: (_, _) async {})));

    expect(find.text('Release to worker'), findsOneWidget);
    expect(find.text('Refund employer'), findsOneWidget);
    expect(find.byType(Checkbox), findsNothing);
  });

  testWidgets('confirm is disabled until a summary and an outcome are given', (tester) async {
    await tester.pumpWidget(_host(ResolveDisputeSheet(onSubmit: (_, _) async {})));
    expect(_confirm(tester).onPressed, isNull);

    await tester.enterText(find.byType(TextField), 'Worker no-show');
    await tester.pump();
    expect(_confirm(tester).onPressed, isNull, reason: 'no outcome chosen yet');

    await tester.tap(find.text('Refund employer'));
    await tester.pump();
    expect(_confirm(tester).onPressed, isNotNull);
  });

  testWidgets('an outcome without a summary stays disabled', (tester) async {
    await tester.pumpWidget(_host(ResolveDisputeSheet(onSubmit: (_, _) async {})));
    await tester.tap(find.text('Release to worker'));
    await tester.pump();
    expect(_confirm(tester).onPressed, isNull);
  });

  testWidgets('submits exactly the chosen outcome', (tester) async {
    final calls = <(String, DisputeOutcome)>[];
    await tester.pumpWidget(
      _host(ResolveDisputeSheet(onSubmit: (text, outcome) async => calls.add((text, outcome)))),
    );
    await tester.enterText(find.byType(TextField), '  Employer cancelled late  ');
    await tester.tap(find.text('Release to worker'));
    await tester.pump();
    await tester.tap(find.text('Refund employer'));
    await tester.pump();
    await tester.tap(find.text('Confirm Resolution'));
    await tester.pumpAndSettle();

    expect(calls, [('Employer cancelled late', DisputeOutcome.refundEmployer)]);
  });

  testWidgets('tapping the selected outcome again clears it and disables confirm', (tester) async {
    await tester.pumpWidget(_host(ResolveDisputeSheet(onSubmit: (_, _) async {})));
    await tester.enterText(find.byType(TextField), 'x');
    await tester.tap(find.text('Release to worker'));
    await tester.pump();
    expect(_confirm(tester).onPressed, isNotNull);

    await tester.tap(find.text('Release to worker'));
    await tester.pump();
    expect(_confirm(tester).onPressed, isNull);
  });
}

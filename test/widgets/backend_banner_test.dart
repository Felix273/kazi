import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kazi/widgets/backend_banner.dart';

Widget _app({required bool emulator, bool enabled = true, String projectId = 'kazi-e81ea'}) {
  return MaterialApp(
    builder: (context, child) => BackendBanner(
      enabled: enabled,
      projectId: projectId,
      usingEmulator: emulator,
      child: child!,
    ),
    home: const Scaffold(body: Center(child: Text('app content'))),
  );
}

Color? _bannerColor(WidgetTester tester) {
  final material = tester.widget<Material>(
    find.ancestor(of: find.textContaining('kazi'), matching: find.byType(Material)).first,
  );
  return material.color;
}

void main() {
  testWidgets('emulator: shows EMULATOR and the project id in a non-red banner', (tester) async {
    await tester.pumpWidget(_app(emulator: true));

    expect(find.text('EMULATOR · kazi-e81ea'), findsOneWidget);
    expect(find.textContaining('REAL BACKEND'), findsNothing);
    expect(_bannerColor(tester), isNot(Colors.red.shade700));
    expect(find.text('app content'), findsOneWidget);
  });

  testWidgets('real backend: shows REAL BACKEND and the project id in red', (tester) async {
    await tester.pumpWidget(_app(emulator: false, projectId: 'kazi-prod'));

    expect(find.text('REAL BACKEND · kazi-prod'), findsOneWidget);
    expect(_bannerColor(tester), Colors.red.shade700);
  });

  testWidgets('staging project id is shown (real backend, red)', (tester) async {
    await tester.pumpWidget(_app(emulator: false, projectId: 'kazi-staging'));

    expect(find.text('REAL BACKEND · kazi-staging'), findsOneWidget);
    expect(_bannerColor(tester), Colors.red.shade700);
  });

  testWidgets('disabled (release builds): no banner, content untouched', (tester) async {
    await tester.pumpWidget(_app(emulator: false, enabled: false));

    expect(find.textContaining('REAL BACKEND'), findsNothing);
    expect(find.textContaining('EMULATOR'), findsNothing);
    expect(find.text('app content'), findsOneWidget);
  });

  testWidgets('banner does not block taps on the app', (tester) async {
    var taps = 0;
    await tester.pumpWidget(
      MaterialApp(
        builder: (context, child) => BackendBanner(
          enabled: true,
          projectId: 'p',
          usingEmulator: false,
          child: child!,
        ),
        home: Scaffold(body: Center(child: TextButton(onPressed: () => taps++, child: const Text('tap me')))),
      ),
    );
    await tester.tap(find.text('tap me'));
    expect(taps, 1);
  });
}

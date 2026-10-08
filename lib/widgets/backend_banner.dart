import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

/// Debug-only strip showing which Firebase project the app talks to and whether it is the emulator.
class BackendBanner extends StatelessWidget {
  const BackendBanner({
    super.key,
    required this.child,
    required this.projectId,
    required this.usingEmulator,
    this.enabled = kDebugMode,
  });

  final Widget child;
  final String projectId;
  final bool usingEmulator;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    if (!enabled) return child;

    return Column(
      children: [
        Material(
          color: usingEmulator ? Colors.green.shade800 : Colors.red.shade700,
          child: SafeArea(
            bottom: false,
            child: SizedBox(
              width: double.infinity,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 3),
                child: Text(
                  '${usingEmulator ? 'EMULATOR' : 'REAL BACKEND'} · $projectId',
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 0.4,
                    decoration: TextDecoration.none,
                  ),
                ),
              ),
            ),
          ),
        ),
        Expanded(
          child: MediaQuery.removePadding(
            context: context,
            removeTop: true,
            child: child,
          ),
        ),
      ],
    );
  }
}

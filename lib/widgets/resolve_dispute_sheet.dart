import 'package:flutter/material.dart';

enum DisputeOutcome { releaseToWorker, refundEmployer }

/// Admin resolution form. An outcome must be chosen explicitly; there is no default.
class ResolveDisputeSheet extends StatefulWidget {
  const ResolveDisputeSheet({super.key, required this.onSubmit});

  final Future<void> Function(String resolution, DisputeOutcome outcome) onSubmit;

  @override
  State<ResolveDisputeSheet> createState() => _ResolveDisputeSheetState();
}

class _ResolveDisputeSheetState extends State<ResolveDisputeSheet> {
  final _resolution = TextEditingController();
  DisputeOutcome? _outcome;
  bool _submitting = false;

  @override
  void dispose() {
    _resolution.dispose();
    super.dispose();
  }

  bool get _canSubmit =>
      !_submitting && _outcome != null && _resolution.text.trim().isNotEmpty;

  Future<void> _submit() async {
    setState(() => _submitting = true);
    try {
      await widget.onSubmit(_resolution.text.trim(), _outcome!);
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Resolve Dispute',
          style: Theme.of(context).textTheme.titleLarge?.copyWith(
            fontWeight: FontWeight.w700,
          ),
        ),
        const SizedBox(height: 16),
        TextField(
          controller: _resolution,
          maxLines: 3,
          onChanged: (_) => setState(() {}),
          decoration: const InputDecoration(
            labelText: 'Resolution Summary',
            hintText: 'Describe outcome or actions taken...',
          ),
        ),
        const SizedBox(height: 16),
        const Text('Escrow outcome (required)'),
        const SizedBox(height: 8),
        SegmentedButton<DisputeOutcome>(
          emptySelectionAllowed: true,
          showSelectedIcon: false,
          segments: const [
            ButtonSegment(
              value: DisputeOutcome.releaseToWorker,
              label: Text('Release to worker'),
            ),
            ButtonSegment(
              value: DisputeOutcome.refundEmployer,
              label: Text('Refund employer'),
            ),
          ],
          selected: _outcome == null ? <DisputeOutcome>{} : {_outcome!},
          onSelectionChanged: (selection) => setState(
            () => _outcome = selection.isEmpty ? null : selection.first,
          ),
        ),
        const SizedBox(height: 24),
        FilledButton(
          onPressed: _canSubmit ? _submit : null,
          child: const Text('Confirm Resolution'),
        ),
      ],
    );
  }
}

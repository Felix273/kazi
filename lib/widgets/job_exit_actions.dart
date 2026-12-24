import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

enum JobExitRole { employer, worker }

/// Mirrors the server rules in cancelHiredJob: hired, not started, no dispute.
bool canExitHiredJob({
  required String? jobStatus,
  String? workStatus,
  String? disputeStatus,
  String? paymentStatus,
}) {
  return jobStatus == 'hired' &&
      workStatus != 'in_progress' &&
      disputeStatus != 'open' &&
      paymentStatus != 'frozen';
}

class HiredJobExitButton extends StatelessWidget {
  const HiredJobExitButton({
    super.key,
    required this.role,
    required this.jobStatus,
    required this.onConfirmed,
    this.workStatus,
    this.disputeStatus,
    this.paymentStatus,
  });

  final JobExitRole role;
  final String? jobStatus;
  final String? workStatus;
  final String? disputeStatus;
  final String? paymentStatus;
  final Future<void> Function() onConfirmed;

  bool get _isEmployer => role == JobExitRole.employer;

  Future<void> _onPressed(BuildContext context) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(
          _isEmployer ? 'Cancel this hired job?' : 'Withdraw from this job?',
        ),
        content: Text(
          _isEmployer
              ? 'The full escrow will be refunded to your Kazi wallet and '
                    'the hired worker will be notified. This cannot be undone.'
              : 'The employer will be refunded and the job will reopen for '
                    'other workers. You will not be able to apply for this '
                    'job again.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: Text(_isEmployer ? 'Keep job' : 'Stay on job'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: Text(_isEmployer ? 'Cancel job' : 'Withdraw'),
          ),
        ],
      ),
    );
    if (confirmed != true || !context.mounted) return;

    final messenger = ScaffoldMessenger.of(context);
    try {
      await onConfirmed();
      messenger.showSnackBar(
        SnackBar(
          content: Text(
            _isEmployer
                ? 'Job cancelled. The escrow was refunded to your Kazi wallet.'
                : 'You have withdrawn from this job.',
          ),
        ),
      );
    } catch (error) {
      messenger.showSnackBar(
        SnackBar(
          content: Text(error.toString().replaceFirst('Bad state: ', '')),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final visible = canExitHiredJob(
      jobStatus: jobStatus,
      workStatus: workStatus,
      disputeStatus: disputeStatus,
      paymentStatus: paymentStatus,
    );
    if (!visible) return const SizedBox.shrink();

    return OutlinedButton.icon(
      onPressed: () => _onPressed(context),
      icon: Icon(
        _isEmployer ? Icons.cancel_outlined : Icons.exit_to_app_rounded,
      ),
      label: Text(_isEmployer ? 'Cancel job' : 'Withdraw'),
    );
  }
}

/// Opens the dispute form, which freezes the payment until Kazi decides.
class ReportProblemButton extends StatelessWidget {
  const ReportProblemButton({
    super.key,
    required this.jobId,
    required this.applicationId,
  });

  final String jobId;
  final String applicationId;

  @override
  Widget build(BuildContext context) {
    return TextButton.icon(
      onPressed: () => context.push(
        '/dispute',
        extra: {'jobId': jobId, 'applicationId': applicationId},
      ),
      icon: const Icon(Icons.flag_outlined),
      label: const Text('Report a problem'),
    );
  }
}

/// Worker Withdraw button driven by the live job document, so it hides during disputes.
class WorkerWithdrawAction extends StatelessWidget {
  const WorkerWithdrawAction({
    super.key,
    required this.jobStream,
    required this.onConfirmed,
  });

  final Stream<Map<String, dynamic>?> jobStream;
  final Future<void> Function() onConfirmed;

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<Map<String, dynamic>?>(
      stream: jobStream,
      builder: (context, snapshot) {
        final job = snapshot.data;
        if (job == null) return const SizedBox.shrink();
        return HiredJobExitButton(
          role: JobExitRole.worker,
          jobStatus: job['status'] as String?,
          workStatus: job['workStatus'] as String?,
          disputeStatus: job['disputeStatus'] as String?,
          paymentStatus: job['paymentStatus'] as String?,
          onConfirmed: onConfirmed,
        );
      },
    );
  }
}

/// Shows the outcome once a hired job has been cancelled and its escrow refunded.
class JobRefundNote extends StatelessWidget {
  const JobRefundNote({
    super.key,
    required this.jobStatus,
    required this.paymentStatus,
    this.refundedAmountKES,
  });

  final String? jobStatus;
  final String? paymentStatus;
  final double? refundedAmountKES;

  @override
  Widget build(BuildContext context) {
    if (jobStatus != 'cancelled' || paymentStatus != 'refunded') {
      return const SizedBox.shrink();
    }
    final amount = refundedAmountKES;
    final text = amount == null
        ? 'Cancelled. The escrow was refunded to your Kazi wallet.'
        : 'Cancelled. KES ${NumberFormat('#,##0').format(amount)} was refunded to your Kazi wallet.';
    final scheme = Theme.of(context).colorScheme;

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: scheme.secondaryContainer,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        children: [
          Icon(Icons.undo_rounded, color: scheme.onSecondaryContainer),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              text,
              style: TextStyle(color: scheme.onSecondaryContainer),
            ),
          ),
        ],
      ),
    );
  }
}

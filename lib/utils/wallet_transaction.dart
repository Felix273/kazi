class WalletTransactionView {
  const WalletTransactionView({
    required this.label,
    required this.isCredit,
    this.note,
  });

  final String label;
  final bool isCredit;

  /// Set when the money did not simply move, such as a failed payment.
  final String? note;
}

/// Direction depends on the viewer: an employer's job_payment is money out, a worker's is money in.
WalletTransactionView describeWalletTransaction(
  Map<String, dynamic> transaction, {
  required bool isEmployer,
}) {
  final type = transaction['type'] as String?;
  final description = transaction['description'] as String?;
  final (label, isCredit) = switch (type) {
    'refund' => ('Refund', true),
    'boost' => ('Job boost', false),
    'withdrawal' => ('M-Pesa withdrawal', false),
    'job_payment' => ('Job payment', !isEmployer),
    'earning' || 'credit' => ('Job payment', true),
    _ => ('Transaction', false),
  };
  final note = switch (transaction['status']) {
    'failed' => 'Failed',
    'pending' => 'Not confirmed yet',
    'processing' => 'On its way',
    'needs_review' => 'Being checked by Kazi',
    'escrowed' => 'Held by Kazi',
    'frozen' => 'Held during the dispute',
    'refunded' => 'Refunded',
    _ => null,
  };
  return WalletTransactionView(
    label: description ?? label,
    isCredit: isCredit,
    note: note,
  );
}

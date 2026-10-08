class WalletTransactionView {
  const WalletTransactionView({required this.label, required this.isCredit});

  final String label;
  final bool isCredit;
}

/// Direction depends on the viewer: an employer's job_payment is money out, a worker's is money in.
WalletTransactionView describeWalletTransaction(
  Map<String, dynamic> transaction, {
  required bool isEmployer,
}) {
  final type = transaction['type'] as String? ?? 'payment';
  final description = transaction['description'] as String?;

  switch (type) {
    case 'refund':
      return const WalletTransactionView(label: 'Job refund', isCredit: true);
    case 'platform_fee':
      return const WalletTransactionView(label: 'Platform fee', isCredit: false);
    case 'withdrawal':
      return WalletTransactionView(
        label: description ?? 'M-Pesa withdrawal',
        isCredit: false,
      );
    case 'job_payment':
      return WalletTransactionView(
        label: description ?? 'Job payment',
        isCredit: !isEmployer,
      );
    case 'earning':
    case 'credit':
      return WalletTransactionView(
        label: description ?? 'Job payment',
        isCredit: true,
      );
    case 'escrow':
      return WalletTransactionView(
        label: description ?? 'Escrow payment',
        isCredit: false,
      );
    default:
      return WalletTransactionView(
        label: description ?? 'Transaction',
        isCredit: false,
      );
  }
}

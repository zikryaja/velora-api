export async function sendBookingEmail(recipient: string, bookingCode: string, trackingToken: string, recovery = false) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.BOOKING_EMAIL_FROM?.trim();
  const publicOrigin = process.env.BOOKING_PUBLIC_ORIGIN?.trim();
  if (!apiKey || !from || !publicOrigin) return 'disabled' as const;

  try {
    const origin = new URL(publicOrigin);
    if (origin.protocol !== 'https:' || origin.username || origin.password ||
        ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) return 'disabled' as const;
    const link = new URL('/track-booking', origin.origin);
    link.hash = new URLSearchParams({ code: bookingCode, token: trackingToken }).toString();
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'Idempotency-Key': recovery
          ? 'velora-recovery/' + bookingCode + '/' + new Date().toISOString().slice(0, 10)
          : 'velora-booking/' + bookingCode,
      },
      body: JSON.stringify({
        from, to: [recipient],
        subject: recovery ? 'Tautan reservasi Velora Hotel' : 'Konfirmasi reservasi Velora Hotel',
        text: [
          recovery ? 'Gunakan tautan berikut untuk melihat reservasi Anda.'
            : 'Reservasi Anda telah dikonfirmasi. Pembayaran dilakukan di hotel saat kedatangan.',
          'Kode reservasi: ' + bookingCode,
          'Lacak reservasi / Track your reservation: ' + link.href,
          'Simpan tautan ini dan jangan bagikan kepada orang lain.',
        ].join('\n\n'),
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    return response.ok ? 'accepted' as const : 'unconfirmed' as const;
  } catch {
    return 'unconfirmed' as const;
  }
}

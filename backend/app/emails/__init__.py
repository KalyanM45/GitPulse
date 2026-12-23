"""Emails GitPulse sends, through Resend (resend.com).

  sender.py     the call to Resend
  templates.py  the design, and the ready-made messages
  people.py     where each member is, so the right message goes to the right people
  service.py    sending from the admin console, its log, and unsubscribing
  account.py    verification and password reset emails

Without RESEND_API_KEY, EMAIL_FROM and EMAIL_REPLY_TO nothing is sent from here: the console can
still preview, and Firebase sends the account emails itself.
"""

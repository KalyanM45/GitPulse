"""Pro subscriptions: what each plan gets, and the payment gateways that sell Pro.

    plans.py     Free vs Pro, and what that means for syncing
    service.py   the subscription stored on each user, and applying gateway updates
    stripe.py    Stripe Checkout, Billing Portal and webhooks
    razorpay.py  Razorpay Subscriptions, Checkout verification and webhooks

Gateways never decide access on their own say-so in the browser: a subscription
only counts once it has been read back from the gateway's API, by a signed webhook
or a signed checkout callback.
"""


class BillingError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message

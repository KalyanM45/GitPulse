"""Countries and states from the free text people write as their location."""

import pytest

from app.services.places import NOWHERE, place


@pytest.mark.parametrize("text, country, state", [
    # The same city name in two countries
    ("Hyderabad", "IN", "Telangana"),
    ("Hyderabad, Telangana", "IN", "Telangana"),
    ("Hyderabad, Sindh", "PK", "Sindh"),
    ("Hyderabad, Pakistan", "PK", "Sindh"),
    ("Cambridge, MA", "US", "Massachusetts"),
    ("Cambridge, UK", "GB", "England"),
    # Cities without their country
    ("Vijayawada", "IN", "Andhra Pradesh"),
    ("Visakhapatnam", "IN", "Andhra Pradesh"),
    ("Bengaluru,Karnataka", "IN", "Karnataka"),
    ("北京", "CN", "Beijing"),
    # Spellings, and a state inside an address
    ("Gurgoan", "IN", "Haryana"),
    ("Keralam", "IN", "Kerala"),
    ("Gujarat Circle", "IN", "Gujarat"),
    ("6C, 1st Ave, Mangadu, Tamil Nadu 600122", "IN", "Tamil Nadu"),
    # IN is Indiana or India, CA California or Canada
    ("Bangalore, IN", "IN", "Karnataka"),
    ("Indianapolis, IN", "US", "Indiana"),
    ("Goshen, Indiana", "US", "Indiana"),
    ("Toronto, CA", "CA", "Ontario"),
    ("San Francisco, CA", "US", "California"),
    ("Portland OR", "US", "Oregon"),
    # Names inside other names
    ("New Jersey", "US", "New Jersey"),
    ("New Mexico", "US", "New Mexico"),
    ("Atlanta, Georgia", "US", "Georgia"),
    ("Tbilisi, Georgia", "GE", "Tbilisi"),
    ("India", "IN", None),
    ("🇮🇳", "IN", None),
])
def test_places(text, country, state):
    p = place(text)
    assert (p.country, p.state_name) == (country, state)


@pytest.mark.parametrize("text", ["", None, "Earth", "Remote", "127.0.0.1", "The Internet, Remote", "/dev/null",
                                  "Cambridge", "Punjab", "Your Heart"])
def test_no_place(text):
    assert place(text) == NOWHERE

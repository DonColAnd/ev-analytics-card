"""Optional dashboard entity fields and same-origin image references."""
import re

# The dashboard configuration is entirely optional. Selected entities are only
# forwarded by ID; the backend does not subscribe or send commands to them.
DASHBOARD_FIELDS = {
    "display_lock": ("lock", "binary_sensor"),
    "doors": ("binary_sensor", "sensor"),
    "headlights": ("light", "switch", "binary_sensor"),
    "front_left": ("binary_sensor", "sensor", "cover", "switch"),
    "front_right": ("binary_sensor", "sensor", "cover", "switch"),
    "rear_left": ("binary_sensor", "sensor", "cover", "switch"),
    "rear_right": ("binary_sensor", "sensor", "cover", "switch"),
    "hood": ("binary_sensor", "sensor", "cover", "switch"),
    "trunk": ("binary_sensor", "sensor", "cover", "switch", "button"),
    "cabin_temperature": ("sensor",),
    "climate_control": ("climate", "switch", "button"),
    "front_left_seat": ("switch", "select", "number", "binary_sensor", "sensor"),
    "front_right_seat": ("switch", "select", "number", "binary_sensor", "sensor"),
    "rear_left_seat": ("switch", "select", "number", "binary_sensor", "sensor"),
    "rear_right_seat": ("switch", "select", "number", "binary_sensor", "sensor"),
    "charge_power": ("sensor",),
    "charge_target": ("sensor", "number", "input_number"),
    "charge_time": ("sensor",),
    'windows': ('binary_sensor', 'sensor'),
    'windows_control': ('cover',),
    'windows_open_all': ('button',),
    'windows_close_all': ('button',),
    'window_front_left': ('cover', 'switch', 'binary_sensor', 'sensor'),
    'window_front_right': ('cover', 'switch', 'binary_sensor', 'sensor'),
    'window_rear_left': ('cover', 'switch', 'binary_sensor', 'sensor'),
    'window_rear_right': ('cover', 'switch', 'binary_sensor', 'sensor'),
    'lock_control': ('lock', 'switch', 'button'),
    'trunk_control': ('cover', 'switch', 'button'),
    'front_defrost': ('switch', 'binary_sensor', 'button'),
    'rear_defrost': ('switch', 'binary_sensor', 'button'),
    'front_left_vent': ('switch', 'select', 'number', 'binary_sensor', 'sensor'),
    'front_right_vent': ('switch', 'select', 'number', 'binary_sensor', 'sensor'),
    'charge_energy': ('sensor',),
    'charge_end': ('sensor',),
    'charge_cost': ('sensor',),
    'charge_mode': ('sensor', 'select', 'input_select'),
    'charge_pv': ('sensor',),
    'charge_error': ('binary_sensor', 'input_boolean'),
    'charge_complete': ('binary_sensor', 'input_boolean'),
    'evcc_power': ('sensor',),
    'evcc_session_energy': ('sensor',),
    'evcc_target': ('sensor', 'number', 'input_number'),
    'evcc_time': ('sensor',),
    'evcc_end': ('sensor',),
    'evcc_mode': ('sensor', 'select', 'input_select'),
    'evcc_pv_share': ('sensor',),
    'evcc_error': ('binary_sensor', 'input_boolean'),
    'evcc_complete': ('binary_sensor', 'input_boolean'),
}

IMAGE_ID = re.compile(r"media-source://image_upload/([a-zA-Z0-9_-]{1,128})")
LOCAL_IMAGE = re.compile(r"/local/[^\s\\]+")

def valid_local_image(value):
    return isinstance(value, str) and LOCAL_IMAGE.fullmatch(value) and ".." not in value

def uploaded_image_url(value):
    """Return HA's own image endpoint for a native image upload selection."""
    if not isinstance(value, dict):
        return None
    content_id = value.get("media_content_id")
    match = IMAGE_ID.fullmatch(content_id) if isinstance(content_id, str) else None
    return f"/api/image/serve/{match.group(1)}/original" if match else None



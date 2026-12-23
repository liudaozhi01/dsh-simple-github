"""Trusted Compose MCP policy. Standard library only; never import checkout code."""
import copy
import json
import re

IMAGE = re.compile(r'sha256:[a-f0-9]{64}')
PIN = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9._/:\-]*@sha256:[a-f0-9]{64}')
HEAD = re.compile(r'[a-f0-9]{40}')
DIGEST = re.compile(r'[a-f0-9]{64}')
HOST = 'xian-dev.thoughtvision.com.cn'
HEALTH_CODE = ('import urllib.request; '
               'r=urllib.request.Request("http://127.0.0.1:18767/oa-mcp/login",'
               'headers={"Host":"xian-dev.thoughtvision.com.cn"}); '
               'o=urllib.request.build_opener(urllib.request.ProxyHandler({})); '
               's=o.open(r,timeout=3); assert s.status==200; s.close()')


def require(value, message):
    if not value:
        raise RuntimeError(message)


def canonical_mcp_service(image):
    # An inactive bootstrap may name the administrator's reviewed Python base.
    # Actual artifacts still require local immutable IDs in artifact_metadata.
    require(type(image) is str and (IMAGE.fullmatch(image) or PIN.fullmatch(image)),
            'MCP requires immutable image ID or reviewed bootstrap digest')
    return {
        'image': image, 'command': ['python3', '/app/remote_https.py'],
        'user': '10001:10001', 'read_only': True, 'cap_drop': ['ALL'],
        'security_opt': ['no-new-privileges:true'],
        'tmpfs': ['/tmp:nosuid,nodev,noexec,size=16m'],
        'pids_limit': 128, 'cpus': 0.5, 'mem_limit': '256m',
        'restart': 'unless-stopped',
        'ports': [{'host_ip': '127.0.0.1', 'published': '18767', 'target': 18767, 'protocol': 'tcp'}],
        'environment': {'MCP_BIND_HOST': '0.0.0.0', 'MCP_PORT': '18767',
                        'MCP_PUBLIC_HOST': HOST, 'MCP_OA_URL': 'http://api:8081',
                        'PYTHONDONTWRITEBYTECODE': '1'},
        'networks': {'internal': None},
        'healthcheck': {'test': ['CMD', 'python3', '-c', HEALTH_CODE],
                        'interval': '10s', 'timeout': '5s', 'start_period': '10s', 'retries': 3},
    }


def validate_mcp_service(normalized, image):
    """Accept Compose's equivalent normalization, never extra service capability."""
    service = normalized.get('services', {}).get('mcp') if 'services' in normalized else normalized
    require(type(service) is dict, 'MCP service required')
    value = copy.deepcopy(service)
    expected = canonical_mcp_service(image)
    # Compose config injects these harmless defaults.
    if value.get('working_dir') == '/app':
        value.pop('working_dir')
    if 'entrypoint' in value and value['entrypoint'] in (None, []):
        value.pop('entrypoint')
    if value.get('cpus') == '0.5':
        value['cpus'] = 0.5
    if value.get('mem_limit') in (268435456, '268435456'):
        value['mem_limit'] = '256m'
    if value.get('security_opt') == ['no-new-privileges=true']:
        value['security_opt'] = ['no-new-privileges:true']
    networks = value.get('networks')
    if networks == ['internal'] or networks == {'internal': {}}:
        value['networks'] = {'internal': None}
    if type(value.get('ports')) is list and len(value['ports']) == 1:
        port = value['ports'][0]
        if type(port) is dict:
            if port.get('published') == 18767:
                port['published'] = '18767'
            if port.get('mode') == 'ingress':
                port.pop('mode')
    health = value.get('healthcheck')
    if type(health) is dict:
        for field, seconds in [('interval', 10), ('timeout', 5), ('start_period', 10)]:
            if health.get(field) == seconds * 1000000000:
                health[field] = str(seconds) + 's'
    # JSON comparison preserves bool/int distinctions and rejects arbitrary keys.
    encode = lambda v: json.dumps(v, sort_keys=True, separators=(',', ':'), allow_nan=False)
    require(encode(value) == encode(expected), 'MCP Compose service differs from fixed policy')


def artifact_metadata(release, image, head):
    require(type(image) is str and IMAGE.fullmatch(image), 'MCP requires immutable image ID')
    require(type(head) is str and HEAD.fullmatch(head), 'MCP commit required')
    rows = json.loads(release.run([release.config['docker'], 'image', 'inspect', image]))
    require(type(rows) is list and len(rows) == 1 and rows[0].get('Id') == image,
            'MCP image identity mismatch')
    labels = rows[0].get('Config', {}).get('Labels', {})
    bundle = labels.get('io.xian.mcp.bundle-sha256')
    require(labels.get('org.opencontainers.image.revision') == head
            and type(bundle) is str and DIGEST.fullmatch(bundle), 'MCP image provenance mismatch')
    return {'head': head, 'imageId': image, 'bundleSha256': bundle}

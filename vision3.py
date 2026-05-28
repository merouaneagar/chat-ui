import base64, json, subprocess, sys

# Get API key
with open('/home/ubuntu-desktop/.hermes/.env') as f:
    for line in f:
        if line.startswith('OPENCODE_GO_API_KEY='):
            api_key = line.strip().split('=', 1)[1]
            break

# Encode image
with open('/home/ubuntu-desktop/.hermes/image_cache/img_0ceeedb2af85.jpg', 'rb') as f:
    img_b64 = base64.b64encode(f.read()).decode()

# Build payload as a temp file to avoid shell escaping issues
payload = {
    "model": "qwen3.6-plus",
    "messages": [{"role": "user", "content": [
        {"type": "text", "text": "Décris précisément cette capture d'écran mobile. Que voit-on dans l'interface ? Détaille le header, les messages, les boutons, les badges, les éléments visibles."},
        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{img_b64}"}}
    ]}],
    "stream": False
}

with open('/tmp/vision_payload.json', 'w') as f:
    json.dump(payload, f)

result = subprocess.run([
    'curl', '-s', '-X', 'POST',
    'https://opencode.ai/zen/go/v1/chat/completions',
    '-H', 'Content-Type: application/json',
    '-H', f'Authorization: Bearer {api_key}',
    '-d', '@/tmp/vision_payload.json'
], capture_output=True, text=True, timeout=60)

try:
    data = json.loads(result.stdout)
    content = data.get('choices', [{}])[0].get('message', {}).get('content', '')
    print(content)
except Exception as e:
    print(f"ERROR: {e}")
    print(f"Raw: {result.stdout[:500]}")
    print(f"Stderr: {result.stderr[:200]}")

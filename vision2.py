import base64, json, urllib.request, sys

# Get API key
with open('/home/ubuntu-desktop/.hermes/.env') as f:
    for line in f:
        if line.startswith('OPENCODE_GO_API_KEY='):
            api_key = line.strip().split('=', 1)[1]
            break

# Encode image
with open('/home/ubuntu-desktop/.hermes/image_cache/img_0ceeedb2af85.jpg', 'rb') as f:
    img_b64 = base64.b64encode(f.read()).decode()

payload = {
    "model": "qwen3.6-plus",
    "messages": [{"role": "user", "content": [
        {"type": "text", "text": "Décris précisément cette capture d'écran mobile. Que voit-on dans l'interface ? Détaille le header, les messages, les boutons, les badges, les éléments visibles."},
        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{img_b64}"}}
    ]}],
    "stream": False
}

req = urllib.request.Request(
    'https://opencode.ai/zen/go/v1/chat/completions',
    data=json.dumps(payload).encode(),
    headers={
        'Content-Type': 'application/json',
        'Authorization': f'Bearer {api_key}'
    }
)

try:
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read())
        content = data.get('choices', [{}])[0].get('message', {}).get('content', '')
        print(content)
except Exception as e:
    print(f"ERROR: {e}")

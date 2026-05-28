#!/usr/bin/env python3
"""
Hermes Bridge - interface entre la Web UI et Hermes Agent.
Maintient des sessions persistantes pour chaque conversation.
"""
import sys
import json
import os
import uuid
import threading

# Ajouter Hermes au path
HERMES_DIR = os.path.expanduser('~/.hermes/hermes-agent')
sys.path.insert(0, HERMES_DIR)

# Charger la config Hermes
import yaml
with open(os.path.expanduser('~/.hermes/config.yaml')) as f:
    CONFIG = yaml.safe_load(f)

# Sessions Hermes (une par conversation web)
sessions = {}
sessions_lock = threading.Lock()

def get_or_create_session(conv_id):
    """Récupère ou crée une session Hermes pour une conversation."""
    with sessions_lock:
        if conv_id in sessions:
            return sessions[conv_id]
        
        # Créer un nouvel agent Hermes
        from run_agent import AIAgent
        
        agent = AIAgent(
            model=CONFIG.get('model', {}).get('default', 'deepseek-v4-flash'),
            provider=CONFIG.get('model', {}).get('provider', 'opencode-go'),
            quiet_mode=True,
            save_trajectories=False,
            max_iterations=15,
            enabled_toolsets=['terminal', 'file', 'web', 'search'],
            platform='web',
            session_id=conv_id,
            skip_context_files=True,
        )
        
        sessions[conv_id] = {
            'agent': agent,
            'created_at': __import__('time').time(),
        }
        return sessions[conv_id]

def handle_message(conv_id, message):
    """
    Traite un message via Hermes et renvoie la réponse en SSE.
    Format de sortie: lignes SSE avec data: {content: "..."}
    """
    try:
        session = get_or_create_session(conv_id)
        agent = session['agent']
        
        # Envoyer le message à Hermes
        response = agent.chat(message)
        
        # Nettoyer la réponse pour le format SSE
        cleaned = response.strip()
        if not cleaned:
            cleaned = "(Hermes n'a pas généré de réponse)"
        
        # Envoyer la réponse complète
        sys.stdout.write(f"data: {json.dumps({'choices': [{'delta': {'content': cleaned}}]})}\n\n")
        sys.stdout.write("data: [DONE]\n\n")
        sys.stdout.flush()
        
    except Exception as e:
        error_msg = f"❌ Erreur Hermes: {str(e)}"
        sys.stdout.write(f"data: {json.dumps({'error': error_msg})}\n\n")
        sys.stdout.write("data: [DONE]\n\n")
        sys.stdout.flush()

def list_sessions():
    """Liste les sessions actives."""
    with sessions_lock:
        return {k: {'created': v['created_at'], 'age_sec': int(__import__('time').time() - v['created_at'])} 
                for k, v in sessions.items()}

def cleanup_sessions(max_age=3600):
    """Nettoie les sessions de plus de max_age secondes."""
    now = __import__('time').time()
    with sessions_lock:
        to_delete = [k for k, v in sessions.items() if now - v['created_at'] > max_age]
        for k in to_delete:
            del sessions[k]
        return to_delete

if __name__ == '__main__':
    if len(sys.argv) < 3:
        print("Usage: hermes_bridge.py <conv_id> <action> [args...]")
        sys.exit(1)
    
    conv_id = sys.argv[1]
    action = sys.argv[2]
    
    if action == 'chat':
        message = sys.argv[3] if len(sys.argv) > 3 else ''
        handle_message(conv_id, message)
    elif action == 'list':
        print(json.dumps(list_sessions()))
    elif action == 'cleanup':
        deleted = cleanup_sessions(int(sys.argv[3]) if len(sys.argv) > 3 else 3600)
        print(json.dumps({'cleaned': deleted}))
    else:
        print(f"Action inconnue: {action}")
        sys.exit(1)

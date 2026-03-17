const API_URL = '/api';

document.addEventListener('DOMContentLoaded', () => {
    fetchTasks();

    document.getElementById('sync-btn').addEventListener('click', () => {
        triggerSync();
    });

    document.getElementById('open-dashboard').addEventListener('click', () => {
        // Open the main app at the default dev port or production location
        window.open('http://localhost:5173', '_blank'); 
    });
});

async function fetchTasks() {
    const taskList = document.getElementById('task-list');
    taskList.innerHTML = '<div class="loading">Loading tasks...</div>';

    try {
        const response = await fetch(`${API_URL}/tasks`);
        if (!response.ok) throw new Error('Failed to fetch tasks');
        
        let tasks = await response.json();
        
        // Filter for pending and sort/limit
        tasks = tasks
            .filter(t => t.status === 'pending')
            .slice(0, 5);

        if (tasks.length === 0) {
            taskList.innerHTML = '<div class="empty-state">No pending action items! 🎉</div>';
            return;
        }

        renderTasks(tasks);
    } catch (error) {
        console.error('Fetch error:', error);
        taskList.innerHTML = '<div class="error-state">Unable to connect to service.</div>';
    }
}

function renderTasks(tasks) {
    const taskList = document.getElementById('task-list');
    taskList.innerHTML = '';

    tasks.forEach(task => {
        const card = document.createElement('div');
        card.className = 'task-card';
        
        const urgencyClass = `urgency-${task.urgency.toLowerCase()}`;
        
        card.innerHTML = `
            <div class="task-urgency ${urgencyClass}"></div>
            <div class="task-header">
                <span class="task-subject">${task.subject}</span>
                <span class="task-time">${formatDate(task.received_at)}</span>
            </div>
            <div class="task-sender">${task.sender}</div>
            <div class="task-description">${task.description}</div>
            <div class="task-actions">
                <button class="btn-sm btn-dismiss" data-id="${task.id}">Dismiss</button>
                <button class="btn-sm btn-complete" data-id="${task.id}">Complete</button>
            </div>
        `;

        // Add event listeners
        card.querySelector('.btn-complete').addEventListener('click', () => updateTaskStatus(task.id, 'completed'));
        card.querySelector('.btn-dismiss').addEventListener('click', () => updateTaskStatus(task.id, 'dismissed'));

        taskList.appendChild(card);
    });
}

async function updateTaskStatus(taskId, status) {
    try {
        const response = await fetch(`${API_URL}/tasks/${taskId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status })
        });

        if (response.ok) {
            fetchTasks(); // Refresh list
        }
    } catch (error) {
        console.error('Update error:', error);
    }
}

async function triggerSync() {
    const syncBtn = document.getElementById('sync-btn');
    const svg = syncBtn.querySelector('svg');
    svg.classList.add('spinning');
    
    try {
        await fetch(`${API_URL}/mail/sync`, { method: 'POST' });
        setTimeout(fetchTasks, 2000); // Give it a moment to process
    } catch (error) {
        console.error('Sync error:', error);
    } finally {
        setTimeout(() => svg.classList.remove('spinning'), 2000);
    }
}

function formatDate(dateStr) {
    const date = new Date(dateStr);
    return date.toLocaleString('en-GB', { 
        hour12: false, 
        hour: '2-digit', 
        minute: '2-digit', 
        day: '2-digit', 
        month: '2-digit', 
        year: 'numeric' 
    });
}

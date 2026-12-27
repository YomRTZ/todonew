import { Router } from 'express';
import { pool } from '../db.js';

const router = Router();

function parseId(rawId) {
  const id = Number(rawId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// GET /api/todos - list all todos
router.get('/', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, title, completed, created_at, updated_at FROM todos ORDER BY created_at DESC, id DESC'
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// POST /api/todos - create a new todo
router.post('/', async (req, res, next) => {
  try {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title) {
      return res.status(400).json({ error: 'Title is required.' });
    }
    if (title.length > 255) {
      return res.status(400).json({ error: 'Title must be 255 characters or fewer.' });
    }

    const { rows } = await pool.query(
      'INSERT INTO todos (title) VALUES ($1) RETURNING id, title, completed, created_at, updated_at',
      [title]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// PATCH /api/todos/:id - update title and/or completed status
router.patch('/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'Invalid todo ID.' });
    }

    const updates = [];
    const values = [];

    if (req.body?.title !== undefined) {
      const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
      if (!title) {
        return res.status(400).json({ error: 'Title cannot be empty.' });
      }
      if (title.length > 255) {
        return res.status(400).json({ error: 'Title must be 255 characters or fewer.' });
      }
      values.push(title);
      updates.push(`title = $${values.length}`);
    }

    if (req.body?.completed !== undefined) {
      if (typeof req.body.completed !== 'boolean') {
        return res.status(400).json({ error: 'Completed must be a boolean.' });
      }
      values.push(req.body.completed);
      updates.push(`completed = $${values.length}`);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'Provide title or completed to update.' });
    }

    values.push(id);
    updates.push('updated_at = NOW()');

    const { rows } = await pool.query(
      `UPDATE todos SET ${updates.join(', ')} WHERE id = $${values.length} RETURNING id, title, completed, created_at, updated_at`,
      values
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Todo not found.' });
    }

    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/todos/:id - delete a todo
router.delete('/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'Invalid todo ID.' });
    }

    const { rowCount } = await pool.query('DELETE FROM todos WHERE id = $1', [id]);
    if (rowCount === 0) {
      return res.status(404).json({ error: 'Todo not found.' });
    }

    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

export default router;

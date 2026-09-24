extends Node2D

class_name SpriteExplosion

## Número de colunas e linhas para dividir o sprite
@export var grid_cols: int = 8
@export var grid_rows: int = 8

## Irregularidade dos pedaços (0 a 1)
@export var irregularity: float = 0.6

## Força da explosão
@export var explosion_force: float = 500.0

## Duração em segundos antes de desaparecer
@export var lifetime: float = 2.0

## Sprite2D a ser explodido
var sprite: Sprite2D
var texture: Texture2D
var original_global_pos: Vector2


func create_explosion(target_sprite: Sprite2D) -> void:
	sprite = target_sprite
	texture = sprite.texture
	
	if texture == null:
		return
	
	original_global_pos = sprite.global_position
	var texture_size = texture.get_size()
	
	var piece_width = texture_size.x / grid_cols
	var piece_height = texture_size.y / grid_rows
	
	# Calcula o offset do sprite (para levar em conta centered)
	var offset = Vector2.ZERO
	if sprite.centered:
		offset = texture_size / 2.0
	
	# Cria um pedaço para cada célula da grade
	for row in range(grid_rows):
		for col in range(grid_cols):
			var piece_rect = Rect2(
				col * piece_width,
				row * piece_height,
				piece_width,
				piece_height
			)
			
			_create_piece(piece_rect, texture, offset, texture_size)
	
	# Esconde o sprite original em vez de deletar
	sprite.hide()
	
	# Agenda destruição de toda a explosão
	await get_tree().create_timer(lifetime).timeout
	queue_free()


func _create_piece(rect: Rect2, full_texture: Texture2D, offset: Vector2, texture_size: Vector2) -> void:
	# Cria um nó raiz para o pedaço
	var piece_root = Node2D.new()
	piece_root.global_position = original_global_pos
	add_child(piece_root)
	
	# Cria o RigidBody2D para física
	var rigidbody = RigidBody2D.new()
	rigidbody.gravity_scale = 1.0
	piece_root.add_child(rigidbody)
	
	# Posição local do pedaço
	var piece_local_pos = rect.get_center() - offset
	
	# Gera vértices irregulares e garante convexidade
	var raw_vertices = _generate_irregular_polygon(rect.size)
	var vertices = Geometry2D.convex_hull(raw_vertices)
	
	# Cria Polygon2D com textura mapeada (visual irregular)
	var polygon = Polygon2D.new()
	polygon.texture = full_texture
	polygon.polygon = vertices
	# UVs: posição global do vértice na textura (centro do pedaço + vértice local)
	var piece_center_in_texture = rect.get_center()
	var uvs = PackedVector2Array()
	for v in vertices:
		uvs.append(piece_center_in_texture + v)
	polygon.uv = uvs
	polygon.position = piece_local_pos
	rigidbody.add_child(polygon)
	
	# Cria collider com mesmo polígono
	var collider = CollisionShape2D.new()
	var shape = ConvexPolygonShape2D.new()
	shape.points = vertices
	collider.shape = shape
	collider.position = piece_local_pos
	rigidbody.add_child(collider)
	
	# Aplica força de explosão
	var center = original_global_pos
	var piece_world_pos = rigidbody.global_position + piece_local_pos
	var direction = (piece_world_pos - center).normalized()
	
	# Adiciona aleatoriedade à direção (espalha mais os pedaços)
	var random_angle = randf_range(-PI / 3.0, PI / 3.0)
	direction = direction.rotated(random_angle)
	
	# Se direção for zero (peça no centro), gera direção aleatória
	if direction.length() < 0.01:
		direction = Vector2.from_angle(randf() * TAU)
	
	var distance = piece_world_pos.distance_to(center)
	var force_multiplier = 1.0 - (distance / texture_size.length()) * 0.5
	# Varia a força de cada pedaço
	force_multiplier *= randf_range(0.6, 1.4)
	
	var impulse = direction * explosion_force * force_multiplier
	rigidbody.apply_central_impulse(impulse)
	
	# Adiciona rotação aleatória
	rigidbody.angular_velocity = randf_range(-8.0, 8.0)


func _generate_irregular_polygon(size: Vector2) -> PackedVector2Array:
	var vertices = PackedVector2Array()
	var avg_radius = (size.x + size.y) / 4.0
	# Número aleatório de vértices entre 5 e 8 (rochas têm cantos pontudos)
	var num_points = randi_range(5, 8)
	var angle_step = TAU / float(num_points)
	
	for i in range(num_points):
		# Varia bastante o ângulo para criar cantos pontiagudos irregulares
		var angle = i * angle_step + randf_range(-angle_step * 0.5, angle_step * 0.5)
		
		# Raio único por vértice (cria pontas e cantos)
		var radius = avg_radius * randf_range(1.0 - irregularity, 1.0 + irregularity * 0.3)
		
		vertices.append(Vector2(cos(angle), sin(angle)) * radius)
	
	return vertices
